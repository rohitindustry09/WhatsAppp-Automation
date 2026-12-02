import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { z } from "zod";
import { db } from "@/lib/db";
import { getWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

const WORKER_ALIVE_MS = 30_000;

export async function GET() {
  const workspace = await getWorkspace();
  const account = await db.whatsAppAccount.findFirstOrThrow({ where: { workspaceId: workspace.id } });
  const workerMissing = !account.heartbeatAt || Date.now() - account.heartbeatAt.getTime() > WORKER_ALIVE_MS;
  const qr = account.status === "WAITING_QR" && account.qr ? await QRCode.toDataURL(account.qr, { margin: 1, width: 280 }) : null;

  return NextResponse.json({
    status: workerMissing ? "STOPPED" : account.status,
    phone: account.phone,
    qr,
    workerMissing,
  });
}

const commandSchema = z.object({ command: z.enum(["CONNECT", "CANCEL", "LOGOUT", "RESTART", "RELOAD_MODEL"]) });

export async function POST(request: Request) {
  const parsed = commandSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid command" }, { status: 400 });

  const workspace = await getWorkspace();
  const account = await db.whatsAppAccount.findFirstOrThrow({ where: { workspaceId: workspace.id } });
  const workerAlive = account.heartbeatAt && Date.now() - account.heartbeatAt.getTime() <= WORKER_ALIVE_MS;
  if (!workerAlive) {
    return NextResponse.json({ error: "The WhatsApp worker isn't running. Restart `npm start`." }, { status: 503 });
  }

  // Show "Starting…" immediately; the worker picks the command up within a second.
  const showStarting = parsed.data.command === "CONNECT" && account.status === "IDLE";
  await db.whatsAppAccount.update({
    where: { id: account.id },
    data: { command: parsed.data.command, ...(showStarting ? { status: "CONNECTING" } : {}) },
  });
  return NextResponse.json({ ok: true });
}
