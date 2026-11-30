import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enqueueMessage } from "@/lib/outbox";
import { notTestContact } from "@/lib/test-contact";
import { renderTemplate } from "@/lib/template";
import { getWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

const MIN_GAP_MS = 6_000;
const MAX_GAP_MS = 14_000;

export async function GET() {
  const campaigns = await db.campaign.findMany({
    orderBy: { createdAt: "desc" },
    take: 50,
    include: { recipients: { select: { status: true } } },
  });
  const rows = campaigns.map((c) => {
    const count = (s: string[]) => c.recipients.filter((r) => s.includes(r.status)).length;
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      createdAt: c.createdAt,
      total: c.recipients.length,
      sent: count(["SENT", "DELIVERED", "READ"]),
      delivered: count(["DELIVERED", "READ"]),
      read: count(["READ"]),
      failed: count(["FAILED"]),
      skipped: count(["SKIPPED"]),
    };
  });
  return NextResponse.json({ campaigns: rows });
}

const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  body: z.string().trim().min(1).max(2000),
  imageUrl: z.string().url().startsWith("https://").optional(),
  contactIds: z.array(z.string()).min(1).max(2000),
});

/**
 * Creates a campaign and queues one message per selected contact, spaced by a random
 * gap so the worker never bursts. Opted-out / blocked contacts are recorded as SKIPPED.
 */
export async function POST(request: Request) {
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const { name, body, imageUrl, contactIds } = parsed.data;

  const workspace = await getWorkspace();
  const contacts = await db.contact.findMany({ where: { id: { in: contactIds }, workspaceId: workspace.id, ...notTestContact } });
  if (contacts.length === 0) return NextResponse.json({ error: "No valid contacts selected" }, { status: 400 });

  const campaign = await db.campaign.create({
    data: { workspaceId: workspace.id, name, body, imageUrl, status: "RUNNING" },
  });

  let at = Date.now();
  let queued = 0;
  for (const contact of contacts) {
    if (!contact.optedIn || contact.blocked) {
      await db.campaignRecipient.create({ data: { campaignId: campaign.id, contactId: contact.id, status: "SKIPPED" } });
      continue;
    }
    at += MIN_GAP_MS + Math.random() * (MAX_GAP_MS - MIN_GAP_MS);
    const message = await enqueueMessage({
      contactId: contact.id,
      body: renderTemplate(body, { name: contact.name?.split(" ")[0] ?? "there", store_name: workspace.name }),
      mediaUrl: imageUrl,
      source: "campaign",
      campaignId: campaign.id,
      sendAfter: new Date(at),
    });
    if (!message) {
      // Not on the test list: skipped, not sent.
      await db.campaignRecipient.create({ data: { campaignId: campaign.id, contactId: contact.id, status: "SKIPPED" } });
      continue;
    }
    await db.campaignRecipient.create({
      data: { campaignId: campaign.id, contactId: contact.id, messageId: message.id },
    });
    queued++;
  }
  return NextResponse.json({ id: campaign.id, queued, skipped: contacts.length - queued });
}

const actionSchema = z.object({ id: z.string(), action: z.enum(["PAUSE", "RESUME", "CANCEL"]) });

export async function PATCH(request: Request) {
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const { id, action } = parsed.data;

  const pending = { campaignId: id, status: action === "RESUME" ? "PAUSED" : "QUEUED" };
  if (action === "PAUSE") {
    await db.message.updateMany({ where: pending, data: { status: "PAUSED" } });
    await db.campaign.update({ where: { id }, data: { status: "PAUSED" } });
  } else if (action === "RESUME") {
    await db.message.updateMany({ where: pending, data: { status: "QUEUED", sendAfter: new Date() } });
    await db.campaign.update({ where: { id }, data: { status: "RUNNING" } });
  } else {
    await db.message.updateMany({ where: { campaignId: id, status: { in: ["QUEUED", "PAUSED"] } }, data: { status: "FAILED", error: "Cancelled" } });
    await db.campaignRecipient.updateMany({ where: { campaignId: id, status: "PENDING" }, data: { status: "SKIPPED" } });
    await db.campaign.update({ where: { id }, data: { status: "CANCELLED" } });
  }
  return NextResponse.json({ ok: true });
}
