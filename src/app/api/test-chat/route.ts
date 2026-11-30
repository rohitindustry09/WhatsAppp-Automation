import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getActiveStore } from "@/lib/active-store";
import { getAssistantError } from "@/lib/assistant-status";
import { AI_KEY, GREETING_KEY } from "@/lib/automation-defaults";
import { getStoreUrl } from "@/lib/store-url";
import { getTestChatView, resetTestChat, sendTestMessage, setImpersonation } from "@/lib/test-chat";
import { getWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

const WORKER_ALIVE_MS = 30_000;

async function workerRunning(): Promise<boolean> {
  const workspace = await getWorkspace();
  const account = await db.whatsAppAccount.findFirst({ where: { workspaceId: workspace.id } });
  return Boolean(account?.heartbeatAt && Date.now() - account.heartbeatAt.getTime() <= WORKER_ALIVE_MS);
}

/** What the page shows next to the chat: is everything the bot needs switched on and running? */
async function setup() {
  const workspace = await getWorkspace();
  const [automations, store, storeUrl, running] = await Promise.all([
    db.automation.findMany({ where: { workspaceId: workspace.id, key: { in: [GREETING_KEY, AI_KEY] } }, select: { key: true, enabled: true } }),
    getActiveStore(),
    getStoreUrl(),
    workerRunning(),
  ]);
  const modelDir = path.join(process.cwd(), "worker", "models");
  const modelReady = existsSync(modelDir) && readdirSync(modelDir).some((f) => f.endsWith(".gguf"));
  return {
    workerRunning: running,
    greetingOn: automations.find((a) => a.key === GREETING_KEY)?.enabled ?? false,
    aiOn: automations.find((a) => a.key === AI_KEY)?.enabled ?? false,
    modelReady,
    aiError: (await getAssistantError())?.message ?? null,
    storeDomain: store?.domain ?? null,
    storeUrl,
  };
}

export async function GET() {
  const [view, config] = await Promise.all([getTestChatView(), setup()]);
  return NextResponse.json({ ...view, setup: config });
}

const sendSchema = z.object({ text: z.string().trim().min(1).max(500) });

/** The tester says something as the customer. The worker's bot answers; nothing goes to WhatsApp. */
export async function POST(request: Request) {
  const parsed = sendSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Type a message first" }, { status: 400 });
  if (!(await workerRunning())) {
    return NextResponse.json({ error: "The bot isn't running. It starts with the app, so restart `npm start` (or `npm run dev` while developing)." }, { status: 503 });
  }
  await sendTestMessage(parsed.data.text);
  return NextResponse.json({ ok: true });
}

/** Start over as a brand-new customer. */
export async function DELETE() {
  await resetTestChat();
  return NextResponse.json({ ok: true });
}

const pretendSchema = z.object({ pretendToBe: z.string().min(1).nullable() });

/** Choose a real customer to pretend to be for order tracking (or null for a brand-new customer). Read-only. */
export async function PATCH(request: Request) {
  const parsed = pretendSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const ok = await setImpersonation(parsed.data.pretendToBe);
  return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Customer not found" }, { status: 404 });
}
