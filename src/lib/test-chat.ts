/**
 * Test chat: a pretend customer you play from the dashboard, talking to the REAL bot (same code, greeting,
 * store data and AI as a real conversation). It never touches WhatsApp:
 *  - the test customer's "phone number" is not a number, and its replies are marked delivered here instead of being sent
 *  - the real outbox query skips it (nextRealOutboxMessage), so a bug elsewhere can't leak a test message to a real person
 *  - it is hidden from the Inbox, Contacts, broadcasts and the Overview numbers
 * The bot runs in the worker (that's where the AI model lives), so the page leaves the customer's message in the
 * database and the worker picks it up, exactly like a message arriving from WhatsApp.
 */
import type { Contact, Conversation, Message } from "@prisma/client";
import { db } from "./db";
import { handleInbound } from "./bot";
import { sanitizeUserText } from "./ai-guard";
import { getConversation } from "./outbox";
import { IMPERSONATE_PREFIX, TEST_NAME, TEST_PHONE, notTestContact } from "./test-contact";
import { getWorkspace } from "./workspace";

export { TEST_PHONE, isTestContact, lookupContactId, notTestContact } from "./test-contact";
const MAX_TEST_MESSAGE_CHARS = 500;
/** Marks a customer message waiting for the worker. Real WhatsApp messages are stored as READ straight away. */
const PENDING = "PENDING";

/** The test customer, created on first use. Blocked on purpose: no automation or broadcast may ever pick it. */
export async function getTestContact(): Promise<Contact> {
  const workspace = await getWorkspace();
  return db.contact.upsert({
    where: { workspaceId_phone: { workspaceId: workspace.id, phone: TEST_PHONE } },
    update: {},
    create: { workspaceId: workspace.id, phone: TEST_PHONE, name: TEST_NAME, blocked: true },
  });
}

async function getTestConversation(): Promise<{ contact: Contact; conversation: Conversation }> {
  const contact = await getTestContact();
  return { contact, conversation: await getConversation(contact.id) };
}

/** The tester typed a message (or tapped the photo button, which sends the marker "[image]"). */
export async function sendTestMessage(rawText: string): Promise<void> {
  const text = rawText === "[image]" ? rawText : sanitizeUserText(rawText).slice(0, MAX_TEST_MESSAGE_CHARS);
  if (!text) return;
  const { conversation } = await getTestConversation();
  await db.message.create({
    data: {
      conversationId: conversation.id,
      direction: "IN",
      type: text === "[image]" ? "image" : "text",
      body: text,
      source: "customer",
      status: PENDING,
    },
  });
}

let processing = false;

/**
 * Worker side: hands each waiting test message to the bot, the way an incoming WhatsApp message is handled.
 * Returns how many were processed.
 */
export async function processPendingTestMessages(): Promise<number> {
  if (processing) return 0;
  processing = true;
  try {
    const { conversation } = await getTestConversation();
    const waiting = await db.message.findMany({
      where: { conversationId: conversation.id, direction: "IN", status: PENDING },
      orderBy: { createdAt: "asc" },
    });
    for (const message of waiting) {
      await db.message.update({ where: { id: message.id }, data: { status: "READ" } });
      // Fresh copies: an earlier message in this batch may have changed the chat's state.
      const contact = await getTestContact();
      const current = await db.conversation.findUniqueOrThrow({ where: { id: conversation.id } });
      await handleInbound(contact, current, message.body ?? "");
      await db.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
    }
    return waiting.length;
  } finally {
    processing = false;
  }
}

/**
 * Worker side: the bot spaces its messages a moment apart (so they read like typing). When one is due, it is
 * marked delivered, which is when the page shows it. Returns how many were released.
 */
export async function releaseDueTestReplies(): Promise<number> {
  const { conversation } = await getTestConversation();
  const result = await db.message.updateMany({
    where: { conversationId: conversation.id, direction: "OUT", status: "QUEUED", sendAfter: { lte: new Date() } },
    data: { status: "READ" },
  });
  return result.count;
}

/**
 * The next due message for the REAL outbox (WhatsApp). The test customer is excluded here, which is the guarantee
 * that nothing from the test chat is ever sent to WhatsApp.
 */
export function nextRealOutboxMessage() {
  return db.message.findFirst({
    where: { direction: "OUT", status: "QUEUED", sendAfter: { lte: new Date() }, conversation: { contact: notTestContact } },
    orderBy: { sendAfter: "asc" },
    include: { conversation: { include: { contact: true } } },
  });
}

/** Start over as a brand-new customer: chat, bot state, tags and opt-out are cleared. */
export async function resetTestChat(): Promise<void> {
  const { contact, conversation } = await getTestConversation();
  await db.message.deleteMany({ where: { conversationId: conversation.id } });
  await db.assistantTurn.deleteMany({ where: { conversationId: conversation.id } }); // the Learning page starts over too
  await db.checkoutDraft.deleteMany({ where: { conversationId: conversation.id } }); // and a checkout left half-way
  await db.conversation.update({ where: { id: conversation.id }, data: { state: "BOT", botStep: null, unread: 0, lastPreview: null, assignedTo: null } });
  await db.contact.update({ where: { id: contact.id }, data: { tags: "", optedIn: true, optOutAt: null } });
}

/** Pretend to be an existing customer for order tracking (or null for a brand-new customer). */
export async function setImpersonation(contactId: string | null): Promise<boolean> {
  const test = await getTestContact();
  if (contactId === null) {
    await db.contact.update({ where: { id: test.id }, data: { notes: null } });
    return true;
  }
  const target = await db.contact.findUnique({ where: { id: contactId } });
  if (!target || target.phone === TEST_PHONE) return false;
  await db.contact.update({ where: { id: test.id }, data: { notes: `${IMPERSONATE_PREFIX}${target.id}` } });
  return true;
}

export interface TestChatMessage {
  id: string;
  direction: "IN" | "OUT";
  body: string | null;
  mediaUrl: string | null;
  createdAt: Date;
}

export interface TestChatView {
  messages: TestChatMessage[];
  /** True while the customer's message is waiting for the worker, or the bot still has messages to deliver. */
  busy: boolean;
  state: string;
  botStep: string | null;
  tags: string[];
  impersonating: { id: string; name: string | null; phone: string } | null;
  /** Real customers who have orders, for "pretend to be". */
  customersWithOrders: { id: string; name: string | null; phone: string; orders: number }[];
  /** What the AI assistant decided for the latest messages (reply, handoff, unsure, menu, safe), for "copy chat" */
  turns: { message: string; outcome: string }[];
}

/** Everything the Test chat page shows. Replies not yet due are held back so they appear one by one. */
export async function getTestChatView(): Promise<TestChatView> {
  const { contact, conversation } = await getTestConversation();
  const [rows, fresh, withOrders, turns] = await Promise.all([
    db.message.findMany({ where: { conversationId: conversation.id }, orderBy: { createdAt: "asc" }, take: 200 }),
    db.contact.findUniqueOrThrow({ where: { id: contact.id } }),
    db.contact.findMany({
      where: { ...notTestContact, orders: { some: {} } },
      select: { id: true, name: true, phone: true, _count: { select: { orders: true } } },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    db.assistantTurn.findMany({ where: { conversationId: conversation.id }, orderBy: { createdAt: "desc" }, take: 15, select: { message: true, outcome: true } }),
  ]);

  const visible = (m: Message) => m.direction === "IN" || m.status !== "QUEUED";
  const impersonatedId = fresh.notes?.startsWith(IMPERSONATE_PREFIX) ? fresh.notes.slice(IMPERSONATE_PREFIX.length) : null;
  const impersonated = impersonatedId ? withOrders.find((c) => c.id === impersonatedId) ?? (await db.contact.findUnique({ where: { id: impersonatedId } })) : null;

  return {
    messages: rows
      .filter(visible)
      .map((m) => ({ id: m.id, direction: m.direction as "IN" | "OUT", body: m.body, mediaUrl: m.mediaUrl, createdAt: m.createdAt })),
    busy: rows.some((m) => (m.direction === "IN" && m.status === PENDING) || (m.direction === "OUT" && m.status === "QUEUED")),
    state: conversation.state,
    botStep: (await db.conversation.findUniqueOrThrow({ where: { id: conversation.id } })).botStep,
    tags: fresh.tags.split(",").map((t) => t.trim()).filter(Boolean),
    impersonating: impersonated ? { id: impersonated.id, name: impersonated.name, phone: impersonated.phone } : null,
    customersWithOrders: withOrders.map((c) => ({ id: c.id, name: c.name, phone: c.phone, orders: c._count.orders })),
    turns: turns.reverse(),
  };
}
