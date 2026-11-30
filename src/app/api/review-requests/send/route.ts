import { NextResponse } from "next/server";
import { z } from "zod";
import { emailConfigured } from "@/lib/email";
import { sendReviewRequests } from "@/lib/review-requests";

export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(1).max(100),
  filters: z.object({
    mode: z.enum(["confirmed", "probable"]),
    olderThanDays: z.number().int().min(0).max(36500).optional(),
    newerThanDays: z.number().int().min(0).max(36500).optional(),
    q: z.string().max(80).optional(),
  }),
  keys: z.array(z.string().max(80)).max(5000).optional(),
  channels: z.array(z.enum(["whatsapp", "email"])).min(1),
  whatsappBody: z.string().trim().max(2000).default(""),
  emailSubject: z.string().trim().max(200).default(""),
  emailBody: z.string().trim().max(5000).default(""),
});

/** Queues the review requests for the chosen customers. WhatsApp goes out paced like a broadcast; email a few seconds apart. */
export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const input = parsed.data;
  if (input.channels.includes("whatsapp") && !input.whatsappBody) return NextResponse.json({ error: "Write the WhatsApp message first." }, { status: 400 });
  if (input.channels.includes("email")) {
    if (!emailConfigured()) return NextResponse.json({ error: "Email is not set up on this server (SMTP settings are missing)." }, { status: 400 });
    if (!input.emailSubject || !input.emailBody) return NextResponse.json({ error: "Write the email subject and message first." }, { status: 400 });
  }
  const result = await sendReviewRequests({ ...input, filters: { ...input.filters, hideAsked: false } });
  return NextResponse.json(result);
}
