import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { getAssistantError } from "@/lib/assistant-status";
import { db } from "@/lib/db";
import { getActiveModelFile } from "@/lib/model-download";
import { getFreshAfterMinutes, refreshAllChats, setFreshAfterMinutes } from "@/lib/session";

export const dynamic = "force-dynamic";

/** What the worker says about loading the model: idle, loading, ready or failed (with the reason). */
async function modelState(): Promise<{ state: string; error?: string; file?: string } | null> {
  const row = await db.setting.findUnique({ where: { key: "ai_model_state" } });
  try {
    return row ? (JSON.parse(row.value) as { state: string; error?: string; file?: string }) : null;
  } catch {
    return null;
  }
}

/** Tells the dashboard whether the local AI model file is downloaded, and the last problem it had (if any). */
export async function GET() {
  const dir = path.join(process.cwd(), "worker", "models");
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".gguf")) : [];
  const largest = files.sort((a, b) => statSync(path.join(dir, b)).size - statSync(path.join(dir, a)).size)[0];
  // The file the worker loads: the dashboard's pick when it is still on disk, else the largest .gguf.
  const preferred = await getActiveModelFile();
  const file = preferred && files.includes(preferred) ? preferred : largest;
  return NextResponse.json({
    modelFound: Boolean(file),
    file: file ?? null,
    sizeMB: file ? Math.round(statSync(path.join(dir, file)).size / 1e6) : null,
    lastError: await getAssistantError(),
    freshAfterMinutes: await getFreshAfterMinutes(),
    modelState: await modelState(),
  });
}

/** The "refresh all chats now" button: every chat starts fresh from now. */
export async function POST() {
  return NextResponse.json({ droppedCheckouts: await refreshAllChats() });
}

/** Sets how long a chat can be quiet before the next message starts it fresh (0 = never). */
export async function PUT(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { freshAfterMinutes?: unknown };
  const minutes = Number(body.freshAfterMinutes);
  if (!Number.isFinite(minutes) || minutes < 0) return NextResponse.json({ error: "Enter a number of minutes (0 turns it off)" }, { status: 400 });
  return NextResponse.json({ freshAfterMinutes: await setFreshAfterMinutes(minutes) });
}
