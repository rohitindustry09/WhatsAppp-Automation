import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enqueueMessage } from "@/lib/outbox";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const conversation = await db.conversation.findUnique({
    where: { id },
    include: {
      contact: { include: { orders: { orderBy: { createdAt: "desc" }, take: 5 } } },
      messages: { orderBy: { createdAt: "asc" }, take: 300 },
    },
  });
  if (!conversation) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (conversation.unread > 0) {
    await db.conversation.update({ where: { id }, data: { unread: 0 } });
  }
  return NextResponse.json({ conversation });
}

const patchSchema = z.object({
  body: z.string().trim().min(1).max(4000).optional(),
  state: z.enum(["BOT", "NEEDS_HUMAN", "HUMAN", "RESOLVED"]).optional(),
});

/** Agent actions: send a reply (also takes over from the bot) and/or change conversation state. */
export async function PATCH(request: Request, { params }: Ctx) {
  const { id } = await params;
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });

  const conversation = await db.conversation.findUnique({ where: { id } });
  if (!conversation) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { body, state } = parsed.data;
  if (body) {
    await enqueueMessage({ contactId: conversation.contactId, body, source: "agent" });
  }
  const nextState = state ?? (body ? "HUMAN" : undefined);
  if (nextState) {
    await db.conversation.update({ where: { id }, data: { state: nextState, ...(nextState === "BOT" ? { botStep: null } : {}) } });
  }
  return NextResponse.json({ ok: true });
}
