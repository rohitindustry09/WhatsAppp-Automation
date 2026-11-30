import { db } from "./db";
import { isAutomated } from "./automation-scope";

/** Finds or creates the single conversation for a contact. */
export async function getConversation(contactId: string) {
  const existing = await db.conversation.findFirst({ where: { contactId } });
  return existing ?? db.conversation.create({ data: { contactId } });
}

export interface EnqueueInput {
  contactId: string;
  body: string;
  source: "agent" | "bot" | "automation" | "campaign";
  mediaUrl?: string | null;
  sendAfter?: Date;
  campaignId?: string;
}

/**
 * Queues an outgoing message. The WhatsApp worker owns the socket and
 * drains QUEUED rows, so the web app never talks to WhatsApp directly.
 */
export async function enqueueMessage(input: EnqueueInput) {
  // While the automation is limited to a list of numbers (team testing), nothing automatic goes to anyone else. A person
  // typing in the dashboard is never limited.
  if (input.source !== "agent") {
    const contact = await db.contact.findUnique({ where: { id: input.contactId }, select: { phone: true } });
    if (contact && !(await isAutomated(contact.phone))) return null;
  }
  const conversation = await getConversation(input.contactId);
  const sendAfter = input.sendAfter ?? new Date();

  const [message] = await db.$transaction([
    db.message.create({
      data: {
        conversationId: conversation.id,
        direction: "OUT",
        type: input.mediaUrl ? "image" : "text",
        body: input.body,
        mediaUrl: input.mediaUrl ?? null,
        source: input.source,
        campaignId: input.campaignId,
        sendAfter,
      },
    }),
    db.conversation.update({
      where: { id: conversation.id },
      data: { lastMessageAt: new Date(), lastPreview: input.body.slice(0, 80) },
    }),
  ]);
  return message;
}
