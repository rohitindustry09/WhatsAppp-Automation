import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { notTestContact } from "@/lib/test-contact";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const filter = new URL(request.url).searchParams.get("filter");
  const where =
    filter === "unread" ? { unread: { gt: 0 } } : filter === "human" ? { state: { in: ["NEEDS_HUMAN", "HUMAN"] } } : {};

  const conversations = await db.conversation.findMany({
    // The Test chat's pretend customer never shows in the real Inbox.
    where: { ...where, contact: notTestContact },
    orderBy: { lastMessageAt: "desc" },
    take: 100,
    include: { contact: { select: { id: true, name: true, phone: true } } },
  });
  return NextResponse.json({ conversations });
}
