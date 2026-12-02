import type { Contact, Conversation } from "@prisma/client";
import { db } from "./db";
import { checkReply, isInjectionAttempt, knowledgeIsUsable, needsPerson, sanitizeUserText, withTimeout } from "./ai-guard";
import { getChatModel, getModelState } from "./ai-registry";
import { rateLastTurn, recordTurn, redact } from "./learning";
import { ackMessage, detailsAck, isAck, withAck, type Analysis } from "./ack";
import { advanceCheckout, rememberProduct } from "./checkout";
import { policyGap } from "./policy-gap";
import { smallTalkReply } from "./smalltalk";
import { extractWithModel, type Extractor } from "./checkout-extract";
import { isGreetingOnly, welcomeMessage } from "./welcome";
import { beginAssistantCall, endAssistantCall, takeAssistantTurn } from "./assistant-limits";
import { clearAssistantError, recordAssistantError } from "./assistant-status";
import { buildTools, searchWords } from "./assistant-tools";
import { liveStock } from "./stock";
import { isAutomated } from "./automation-scope";
import { NOTIFY_ME, watchProduct } from "./restock";
import { sessionStart, startedFresh, startFresh } from "./session";
import { runAssistant, type AssistantInput, type AssistantOutcome, type AssistantResult, type ProductHit } from "./assistant";
import { AI_KEY, AI_KNOWLEDGE_PLACEHOLDER, GREETING_KEY, GREETING_TEMPLATE } from "./automation-defaults";
import { applyCodDecision } from "./cod";
import { enqueueMessage } from "./outbox";
import { getActiveStore } from "./active-store";
import { lookupContactId } from "./test-contact";
import { getStoreUrl } from "./store-url";
import { formatAddress, formatItems, renderTemplate, type Address, type OrderItem } from "./template";

const IDLE_RESET_MS = 24 * 60 * 60 * 1000;
/** Gap between the messages of one bot answer: keeps them in order and reads like a person typing. */
const MESSAGE_GAP_MS = 700;

/** The numbered menu. The numbers are fixed in code; the greeting text that shows them is editable on the dashboard. */
const OPTIONS = [
  { key: "1", label: "1️⃣ Product Inquiry" },
  { key: "2", label: "2️⃣ Price & Availability" },
  { key: "3", label: "3️⃣ Bulk / Wholesale Order" },
  { key: "4", label: "4️⃣ Custom Order" },
  { key: "5", label: "5️⃣ Order Tracking" },
] as const;
type OptionKey = (typeof OPTIONS)[number]["key"];

const optionLines = (except?: string) =>
  OPTIONS.filter((o) => o.key !== except)
    .map((o) => o.label)
    .join("\n");

type Send = (body: string, mediaUrl?: string | null) => Promise<unknown>;

interface Ctx {
  contact: Contact;
  conversation: Conversation;
  send: Send;
}

/** Queues the messages of one answer in order, each a moment after the last. */
function sequencer(contactId: string): Send {
  let n = 0;
  return (body, mediaUrl) =>
    enqueueMessage({
      contactId,
      body,
      mediaUrl,
      source: "bot",
      sendAfter: new Date(Date.now() + n++ * MESSAGE_GAP_MS),
    });
}

/**
 * Sent after an answer that needs nothing more from the customer: the options that are left, and a reminder that
 * the one just used can be repeated. The customer stays in the menu, so any option can be picked again.
 */
function followUp(used: string): string {
  return `Anything else I can help with?\n\n${optionLines(used)}\n\nReply with a number, or send ${used} again to repeat that.`;
}

/** Asks the customer for details, while keeping the other options one tap away. */
const askWithOptions = (prompt: string, used: string) => `${prompt}\n\nOr choose another option:\n${optionLines(used)}`;

/** Shown when a customer in the menu types something that isn't an option. */
function menuHint(): string {
  return `Sorry, I didn't catch that. Please reply with a number:\n\n${optionLines()}`;
}

const norm = (t: string) => t.trim().toLowerCase();

// ---------------------------------------------------------------------------------------------
// Greeting
// ---------------------------------------------------------------------------------------------

/**
 * Sends the greeting & menu configured on the Order messages page, with the connected store's real website address
 * filled in for {{store_url}}. Returns false when that automation is switched off, so the caller stays silent.
 */
async function sendGreeting(contact: Contact, send: Send): Promise<boolean> {
  const automation = await db.automation.findUnique({
    where: { workspaceId_key: { workspaceId: contact.workspaceId, key: GREETING_KEY } },
  });
  if (automation && !automation.enabled) return false;

  const [workspace, storeUrl] = await Promise.all([db.workspace.findUnique({ where: { id: contact.workspaceId } }), getStoreUrl()]);

  // No store connected yet: drop the line with the website instead of sending an empty link.
  let template = automation?.template ?? GREETING_TEMPLATE;
  if (!storeUrl) {
    template = template
      .split("\n")
      .filter((line) => !line.includes("{{store_url}}"))
      .join("\n");
  }

  await send(
    renderTemplate(template, {
      name: contact.name?.split(" ")[0] ?? "there",
      store_name: workspace?.name ?? "",
      store_url: storeUrl ?? "",
    }),
  );

  if (automation) {
    // Counts how often it was sent; orderId stays empty because this isn't tied to an order.
    await db.automationLog
      .create({ data: { automationId: automation.id, orderId: null, phone: contact.phone, status: "SENT" } })
      .catch(() => undefined);
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// COD confirmation replies
// ---------------------------------------------------------------------------------------------

async function handleCodReply(contact: Contact, text: string, send: Send): Promise<boolean> {
  const word = norm(text);
  const action = ["confirm", "yes", "confirmed"].includes(word)
    ? "CONFIRM"
    : ["cancel", "no"].includes(word)
      ? "CANCEL"
      : word === "edit"
        ? "EDIT"
        : null;
  if (!action) return false;

  const pending = await db.order.findFirst({
    where: { contactId: contact.id, isCOD: true, codStatus: "PENDING" },
    orderBy: { createdAt: "desc" },
  });
  if (!pending) return false;

  if (action === "EDIT") {
    await db.conversation.updateMany({ where: { contactId: contact.id }, data: { state: "NEEDS_HUMAN" } });
    await send(`Sure, an agent will help you update the address for ${pending.orderNumber} shortly. 🙏\n\n(Send *menu* anytime to see the options again.)`);
    return true;
  }

  await applyCodDecision(pending.id, action, "customer");
  await send(
    action === "CONFIRM"
      ? `Thank you! ✅ Order ${pending.orderNumber} is confirmed and will ship soon.`
      : `Okay, order ${pending.orderNumber} has been cancelled.`,
  );
  return true;
}

// ---------------------------------------------------------------------------------------------
// The five options
// ---------------------------------------------------------------------------------------------

/**
 * Options that need details from the customer put the chat in an "asking" step. The customer's next message is then
 * taken as their details: it is tagged for your team and the chat is handed over (with the bot quiet until "menu").
 */
type Topic = "inquiry" | "price" | "bulk" | "custom" | "order";
const ASK = "ASK:";
const askStep = (topic: Topic) => `${ASK}${topic}`;

const TOPIC_TAG: Record<Topic, string> = {
  inquiry: "product-inquiry",
  price: "price-query",
  bulk: "bulk-lead",
  custom: "custom-order",
  order: "order-help",
};

const TOPIC_THANKS: Record<Topic, string> = {
  inquiry: "Thank you! Our team will share the details of that piece shortly. 😊",
  price: "Thank you! We'll confirm the price and availability and get back to you shortly. 😊",
  bulk: "Thank you! Our team will review your requirement and send you the best wholesale price shortly. 🙌",
  custom: "Thank you! Our team will review your custom requirement and get back to you shortly. ✨",
  order: "Thank you! Our team will check your order and get back to you shortly. 🙏",
};

function topicOf(botStep: string | null): Topic | null {
  if (!botStep?.startsWith(ASK)) return null;
  const topic = botStep.slice(ASK.length);
  return topic in TOPIC_TAG ? (topic as Topic) : null;
}

const setStep = (conversation: Conversation, botStep: string) =>
  db.conversation.update({ where: { id: conversation.id }, data: { botStep, state: "BOT" } });

async function addTag(contactId: string, tag: string) {
  const row = await db.contact.findUnique({ where: { id: contactId }, select: { tags: true } });
  const tags = new Set((row?.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean));
  if (tags.has(tag)) return;
  tags.add(tag);
  await db.contact.update({ where: { id: contactId }, data: { tags: [...tags].join(",") } });
}

/** The customer sent their details: tag them for the team, hand the chat over, and say what happens next. */
async function captureDetails({ contact, conversation, send }: Ctx, topic: Topic) {
  await addTag(contact.id, TOPIC_TAG[topic]);
  await db.conversation.update({ where: { id: conversation.id }, data: { state: "NEEDS_HUMAN", botStep: null } });
  await send(`${TOPIC_THANKS[topic]}\n\n(Send *menu* anytime to see the options again.)`);
}

/** Products of the active store only (an older connected store's catalogue is never offered to customers). */
async function activeProducts(where: { inStock?: boolean }, take: number) {
  const store = await getActiveStore();
  if (!store) return [];
  return db.product.findMany({ where: { storeId: store.id, ...where }, orderBy: { updatedAt: "desc" }, take });
}

/** 1: show a few in-stock pieces with photo, price and a link on the store's real domain, then ask which one. */
async function productInquiry({ conversation, send }: Ctx) {
  const products = await activeProducts({ inStock: true }, 5);
  const base = await getStoreUrl();
  if (products.length === 0) {
    await send("Our catalogue is being updated, but we'd love to help. 😊");
  } else {
    for (const p of products) {
      await send(`*${p.title}*\n₹${p.price}${base ? `\n${base}/products/${p.handle}` : ""}`, p.imageUrl);
    }
  }
  await send(askWithOptions("Which piece are you interested in? Reply with its name (or send a photo) and our team will help you. 😊", "1"));
  await setStep(conversation, askStep("inquiry"));
}

/** 2: a short price list with stock status, then ask which product they want confirmed. */
async function priceAndAvailability({ conversation, send }: Ctx) {
  const products = await activeProducts({}, 10);
  if (products.length === 0) {
    await send("Our price list is being updated. Tell us which piece you'd like and we'll confirm the price and availability. 😊");
  } else {
    const lines = products.map((p) => `• ${p.title} – ₹${p.price} ${p.inStock ? "✅ In stock" : "❌ Out of stock"}`).join("\n");
    await send(`Here are some of our prices:\n\n${lines}`);
  }
  await send(askWithOptions("Send the product name for the exact price & availability, and our team will confirm. 😊", "2"));
  await setStep(conversation, askStep("price"));
}

/** 3 */
async function bulkOrder({ conversation, send }: Ctx) {
  await send(
    askWithOptions(
      "Bulk and wholesale orders are welcome! 🙌\nPlease share in one message:\n• The products you need\n• Quantity\n• Your city\n\nOur team will get back to you with the best price.",
      "3",
    ),
  );
  await setStep(conversation, askStep("bulk"));
}

/** 4 */
async function customOrder({ conversation, send }: Ctx) {
  await send(
    askWithOptions(
      "We love making custom pieces! ✨\nPlease share in one message:\n• What you'd like (item, size, finish)\n• Any engraving or design (a reference photo helps)\n• Quantity and when you need it\n\nOur team will review it and reply shortly.",
      "4",
    ),
  );
  await setStep(conversation, askStep("custom"));
}

/** 5: real order status from the database. With no order found it asks for the order number instead of dead-ending. */
async function orderTracking({ contact, conversation, send }: Ctx) {
  const orders = await db.order.findMany({ where: { contactId: lookupContactId(contact) }, orderBy: { createdAt: "desc" }, take: 3 });

  if (orders.length === 0) {
    await send(
      askWithOptions(
        "I couldn't find an order linked to this number. 🤔\nIf you ordered with a different number, reply with your order number and our team will check it for you.",
        "5",
      ),
    );
    await setStep(conversation, askStep("order"));
    return;
  }

  const lines = orders.map((o) => {
    const items = formatItems(JSON.parse(o.itemsJson) as OrderItem[]);
    const status = o.fulfillment === "fulfilled" ? "Shipped 📦" : o.codStatus === "CANCELLED" ? "Cancelled" : "Being prepared";
    const track = o.trackingUrl ? `\nTrack: ${o.trackingUrl}` : "";
    return `*${o.orderNumber}* – ${status}\n${items}\nShipping to: ${formatAddress(JSON.parse(o.addressJson) as Address)}${track}`;
  });
  await send(lines.join("\n\n"));
  await send(followUp("5"));
  await setStep(conversation, "MENU");
}

const OPTION_HANDLERS: Record<OptionKey, (ctx: Ctx) => Promise<void>> = {
  "1": productInquiry,
  "2": priceAndAvailability,
  "3": bulkOrder,
  "4": customOrder,
  "5": orderTracking,
};

/** Typing "agent" or "human" (or the AI/rules finding the customer wants a person) hands the chat to the team. */
async function handOff(conversation: Conversation, send: Send, lead = "Connecting you to our team. We'll reply here shortly. 🙏") {
  await db.conversation.update({ where: { id: conversation.id }, data: { state: "NEEDS_HUMAN" } });
  await send(`${lead}\n\n(Send *menu* anytime to see the options again.)`);
}

// ---------------------------------------------------------------------------------------------
// The AI assistant: a real conversation instead of a menu, run by an open-source model on this computer. Plain code
// finds the facts (products, the chatting customer's own orders), the model writes the reply, and every reply is
// checked before it is sent. Opt-outs, COD replies, refunds/complaints and manipulation are decided by plain code,
// never by the model. With the assistant off, no model, a problem, or a queue, the numbered menu answers instead.
// ---------------------------------------------------------------------------------------------

const AI_WARMING_UP = "I'm just starting up and will be ready in a minute or two. 🙏 Please send your message again shortly and I'll answer it.";
const AI_TIMEOUT_MS = Number(process.env.ASSISTANT_TIMEOUT_MS ?? 90_000);
const AI_HISTORY_MESSAGES = 14;
/** How long a "would you like me to connect you with our team?" stays open for a yes */
const TEAM_OFFER_MS = 30 * 60_000;
const AI_MAX_USER_CHARS = 1000;
const AI_MAX_HISTORY_CHARS = 600;

const AI_OFF_TOPIC = "I can only help with orders and questions about our store. 😊";
const AI_RETRY = "Sorry, that took me longer than expected. Could you send your message once more? 🙏";
const AI_NOT_SURE = "I'm not sure about that one, so I'll let our team help you. 🙏";
const AI_HANDOFF = "Connecting you to our team. We'll reply here shortly. 🙏";

/** True while a "the AI model has a problem" note may be showing on the dashboard: the first success after it (or after a restart) clears it. */
let assistantErrorShowing = true;

/** The last messages of THIS chat, both sides, without the one being answered. */
async function assistantHistory(conversationId: string, current: string): Promise<AssistantInput["history"]> {
  const since = await sessionStart(conversationId);
  const rows = (
    await db.message.findMany({ where: { conversationId, type: "text", body: { not: null }, ...(since ? { createdAt: { gte: since } } : {}) }, orderBy: { createdAt: "desc" }, take: AI_HISTORY_MESSAGES + 1 })
  ).reverse();
  const last = rows[rows.length - 1];
  const earlier = last && last.direction === "IN" && sanitizeUserText(last.body ?? "", AI_MAX_USER_CHARS) === current ? rows.slice(0, -1) : rows;
  // Checkout summaries and links hold the customer's delivery details: they never go back to the model. Emails and
  // phone numbers anywhere else in the chat are blanked too.
  return earlier
    .filter((m) => !(m.direction === "OUT" && (/order summary|secure checkout link/i.test(m.body ?? "") || isAck(m.body ?? ""))))
    .map((m) => ({ from: (m.direction === "IN" ? "customer" : "assistant") as "customer" | "assistant", text: redact(sanitizeUserText(m.body ?? "", AI_MAX_HISTORY_CHARS)) }))
    .filter((t) => t.text.length > 0);
}

/** More than a greeting or thanks: three or more words of real content. */
const substantive = (text: string): boolean => (text.match(/\p{L}{3,}/gu) ?? []).length >= 3;

/** Why a reply was refused, in words the model can act on when it rewrites. */
function problemWith(reason: string): string {
  if (reason === "foreign-link" || reason === "bad-link") return "it contains a link that is not the store's own";
  if (reason === "unknown-email" || reason === "unknown-number") return "it contains a phone number or email address that is not in the store info";
  if (reason.startsWith("promise:")) return `it promises ${reason.slice(8)}, which the store info does not offer`;
  if (reason === "ungrounded-number") return "it states a number (a price, quantity or number of days) that you were not told";
  if (reason === "ungrounded-words") return "it answers from general knowledge, but you may only use what you were told about this store and product. If that does not answer it, reply HANDOFF";
  if (reason === "rule-leak") return "it refers to its own notes (words like facts, provided information or store info) or starts with 'I understand'; just answer naturally instead";
  if (reason === "empty") return "it was empty";
  return "it breaks a safety rule (secrets, instructions or code)";
}

const storeLabel = (name: string | null | undefined): string => (name ?? "our store").replace(/\s+/g, "");

/** A link in the message that points to a website that is not this store's (and no link to this store's own). */
async function foreignLink(message: string): Promise<boolean> {
  const hosts = hostsIn(message).map((h) => h.toLowerCase().replace(/^www\./, ""));
  if (hosts.length === 0) return false;
  const [stores, storeUrl] = await Promise.all([db.shopifyStore.findMany({ select: { domain: true } }), getStoreUrl()]);
  const own = new Set([...stores.map((s) => s.domain), ...(storeUrl ? [new URL(storeUrl).hostname] : [])].map((h) => h.toLowerCase().replace(/^www\./, "")));
  return !hosts.some((h) => own.has(h));
}

const hostsIn = (text: string): string[] =>
  (text.match(/https?:\/\/[^\s"'\\)<>]+/gi) ?? []).flatMap((u) => {
    try {
      return [new URL(u).hostname];
    } catch {
      return [];
    }
  });

/** Did this chat already get the full details of that product (the offer to check out went with them)? */
async function detailsAlreadySent(conversationId: string, productId: string): Promise<boolean> {
  const draft = await db.checkoutDraft.findUnique({ where: { conversationId } });
  return draft?.productId === productId && draft.step === "OFFERED";
}

/** What the assistant itself said last in this chat (newest last): so it never uses the same wording twice in a row. */
async function recentBotReplies(conversationId: string): Promise<string[]> {
  const since = await sessionStart(conversationId);
  const rows = await db.message.findMany({ where: { conversationId, direction: "OUT", type: "text", body: { not: null }, ...(since ? { createdAt: { gte: since } } : {}) }, orderBy: { createdAt: "desc" }, take: 6, select: { body: true } });
  return rows.map((r) => r.body ?? "").reverse();
}

/** A product's own name: the part of its title before the first separator. */
const nameOf = (title: string): string => (title.split(/\s[–—-]\s|\s\|\s|,/)[0] ?? title).trim();
const stemOf = (w: string): string => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
const tokensOf = (text: string): string[] => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(stemOf);

const ORDER_FILLER = new Set("want wanna need order buy purchase take add also too another this that product products item items one more please plus get like".split(" "));

/** The one product a phrase names: a store link in it, or the catalogue product whose name it matches best. */
async function productFromPhrase(tools: ReturnType<typeof buildTools>, phrase: string): Promise<{ id: string } | null> {
  const handle = phrase.match(/\/products\/([a-z0-9][a-z0-9-]*)/i)?.[1];
  if (handle) {
    const linked = await tools.productByHandle?.(handle);
    return linked?.id ? { id: linked.id } : null;
  }
  const typed = searchWords(phrase.replace(/https?:\/\/\S+/gi, " "));
  // "i want to order this product too X": the ordering words are not part of the product's name.
  const words = typed.filter((w) => !ORDER_FILLER.has(w)).length > 0 ? typed.filter((w) => !ORDER_FILLER.has(w)) : typed;
  if (words.length === 0) return null;
  const hits = (await tools.searchProducts(words.join(" "), { limit: 80 })).filter((h) => h.id);
  if (hits.length === 1 && hits[0]?.id) return { id: hits[0].id };
  const wanted = words.map(stemOf);
  const asked = new Set(wanted);
  // Every word they typed is in the title: the closest (shortest) name wins.
  const containing = hits.filter((h) => wanted.every((w) => h.title.toLowerCase().includes(w)));
  const closest = [...containing].sort((a, b) => a.title.length - b.title.length)[0];
  if (closest?.id && nameOf(closest.title).split(/\s+/).length <= words.length + 1) return { id: closest.id };
  // They typed a little more than the name ("brass lord ganesh statue"): a product whose whole name is in what they typed.
  const inside = hits.filter((h) => tokensOf(nameOf(h.title)).length >= 2 && tokensOf(nameOf(h.title)).every((t) => asked.has(t)));
  const best = [...inside].sort((a, b) => tokensOf(nameOf(b.title)).length - tokensOf(nameOf(a.title)).length)[0];
  return best?.id ? { id: best.id } : null;
}

const ALL_OF_THEM = /\b(?:both|all(?:\s+of\s+them|\s+the\s+products)?|dono|sab|these|those|them|(?:two|2)\s+(?:products?|items?|pieces?|ones?|idols?))\b/i;

/** The products a message talks about: links, names in quotes, "both" (the ones just listed), or the one it names. */
async function productsFromMessage(tools: ReturnType<typeof buildTools>, message: string, lastBot: string): Promise<{ id: string }[]> {
  const unique = (list: ({ id: string } | null)[]): { id: string }[] => [...new Map(list.filter((p): p is { id: string } => Boolean(p)).map((p) => [p.id, p])).values()];

  const linked = [...message.matchAll(/\/products\/([a-z0-9][a-z0-9-]*)/gi)].map((m) => m[0]);
  if (linked.length) return unique(await Promise.all(linked.map((l) => productFromPhrase(tools, l))));

  const quoted = [...message.matchAll(/["“”]([^"“”]{4,})["“”]/g)].map((m) => m[1] ?? "");
  if (quoted.length) {
    const found = unique(await Promise.all(quoted.map((q) => productFromPhrase(tools, q))));
    if (found.length) return found;
  }

  // "both" / "all of them": the products the assistant just listed (by their links, or by their names in bold).
  if (ALL_OF_THEM.test(message) && lastBot) {
    const handles = [...lastBot.matchAll(/\/products\/([a-z0-9][a-z0-9-]*)/gi)].map((m) => m[0]);
    const names = [...lastBot.matchAll(/\*([^*\n]{4,})\*/g)].map((m) => m[1] ?? "");
    const found = unique(await Promise.all((handles.length ? handles : names).slice(0, 4).map((x) => productFromPhrase(tools, x))));
    if (found.length) return found;
  }

  // "the brass lamp and the brass bell"
  const parts = message.split(/\s+(?:and|aur|plus|&)\s+|,/i).filter((part) => searchWords(part).length >= 2);
  if (parts.length >= 2) {
    const found = unique(await Promise.all(parts.map((part) => productFromPhrase(tools, part))));
    if (found.length >= 2) return found;
  }

  return unique([await productFromPhrase(tools, message)]);
}

/** The products the assistant listed last (the newest of its recent replies that links two or more products), in the order shown. */
async function shownProducts(tools: ReturnType<typeof buildTools>, replies: string[]): Promise<ProductHit[]> {
  for (const reply of [...replies].reverse()) {
    const handles = [...new Set([...reply.matchAll(/\/products\/([a-z0-9][a-z0-9-]*)/gi)].map((m) => m[1] ?? ""))];
    if (handles.length < 2) continue;
    const found = await Promise.all(handles.slice(0, 3).map((h) => tools.productByHandle?.(h) ?? Promise.resolve(null)));
    return found.filter((p): p is ProductHit => Boolean(p));
  }
  return [];
}

/** Answers "notify me when it is back": watches the product the customer means (named, or the one being discussed). */
async function notifyReply(contact: Contact, conversationId: string, tools: ReturnType<typeof buildTools>, message: string, lastBot: string): Promise<string> {
  const named = (await productsFromMessage(tools, message, lastBot))[0]?.id;
  const draft = await db.checkoutDraft.findUnique({ where: { conversationId } });
  const product = (named ?? draft?.productId) ? await db.product.findUnique({ where: { id: (named ?? draft?.productId) as string } }) : null;
  if (!product) return "Of course! Which product should I watch for you? Send me its name or link, and I'll message you here as soon as it's back in stock. 🔔";
  const title = (product.title.split(/\s[–—-]\s|\s\|\s|,/)[0] ?? product.title).trim();
  if (product.inStock) return `Good news: *${title}* is in stock right now! 🎉 Would you like me to set up a checkout link for it? 🛒`;
  await watchProduct(contact.id, product.id);
  return `Done! 🔔 I'll message you here as soon as *${title}* is back in stock.`;
}

/** Moves the chat to the team without the menu's "send *menu*" note: the assistant has no menu. */
async function assistantHandOff(conversation: Conversation, send: Send, lead: string) {
  await db.conversation.update({ where: { id: conversation.id }, data: { state: "NEEDS_HUMAN", botStep: null } });
  await send(lead);
}

/** Returns true when the assistant dealt with the message, false when the menu bot should (off, no model, problem, queue, limit). */
async function tryAssistant({ contact, conversation, send }: Ctx, text: string): Promise<boolean> {
  const model = getChatModel();
  if (!model) return false;
  const ai = await db.automation.findUnique({ where: { workspaceId_key: { workspaceId: contact.workspaceId, key: AI_KEY } } });
  if (!ai?.enabled) return false;

  // The model is still being loaded into memory (just downloaded or restarted): say so at once, kindly, instead of
  // making the customer wait out a timeout and then get a menu or an apology.
  if (getModelState() === "loading") {
    await recordTurn(conversation.id, sanitizeUserText(text, AI_MAX_USER_CHARS) || text, "reply", AI_WARMING_UP);
    await send(AI_WARMING_UP);
    return true;
  }
  // The model could not be loaded (the dashboard says why): the numbered menu answers, and it is not reloaded for every message.
  if (getModelState() === "failed") return false;

  let message = sanitizeUserText(text, AI_MAX_USER_CHARS);
  if (!message) return false;

  // Decided by plain code, before and without the model.
  if (isInjectionAttempt(message)) {
    await send(AI_OFF_TOPIC);
    return true;
  }

  // A link to some other website is never opened or looked up: the customer is told at once that only this store's
  // products can be shared.
  const foreign = await foreignLink(message);
  if (foreign) {
    const workspace = await db.workspace.findUnique({ where: { id: contact.workspaceId } });
    const text = `That link is from another website, so I can't help with it. 🙏\n\nI can only share details and help you order products from *${storeLabel(workspace?.name)}*. Tell me what you're looking for (for example "brass lamp") and I'll show you what we have. 😊`;
    await recordTurn(conversation.id, message, "reply", text);
    await db.conversation.update({ where: { id: conversation.id }, data: { botStep: null, state: "BOT" } });
    await send(text);
    return true;
  }

  // A checkout under way, or a customer who wants to buy: plain code walks them through it (no model), ending with a
  // link to the store's own secure checkout.
  const tools = buildTools(contact);
  // "Tell me when it is back in stock": remembered, and the customer is messaged once when the stock refresh sees it again.
  if (NOTIFY_ME.test(message)) {
    const reply = await notifyReply(contact, conversation.id, tools, message, (await recentBotReplies(conversation.id)).at(-1) ?? "");
    await recordTurn(conversation.id, message, "reply", reply);
    await send(reply);
    return true;
  }

  // The customer says yes to "would you like me to connect you with our team?": that is the handover.
  const lastTurn = await db.assistantTurn.findFirst({ where: { conversationId: conversation.id }, orderBy: { createdAt: "desc" } });
  if (lastTurn?.outcome === "unsure" && lastTurn.reply && Date.now() - lastTurn.createdAt.getTime() < TEAM_OFFER_MS && /^\s*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|please|haan|han|ha|ji|connect|go\s*ahead)\b[\s\S]{0,30}$/i.test(message)) {
    await recordTurn(conversation.id, message, "handoff");
    await assistantHandOff(conversation, send, AI_HANDOFF);
    return true;
  }

  // The model reads the customer's delivery details out of their message; with no free capacity it finds nothing and
  // the checkout simply asks for what is missing.
  const extract: Extractor = async (text) => {
    if (!beginAssistantCall()) return {};
    try {
      return await withAck(withTimeout(extractWithModel(model, text), AI_TIMEOUT_MS), async () => send(detailsAck(await recentBotReplies(conversation.id))));
    } catch {
      return {};
    } finally {
      endAssistantCall();
    }
  };
  // "both" after the assistant listed products to choose from means all of them.
  // The products the assistant last put in front of the customer (a listing in the last few messages), even when a
  // later reply (an apology, a question) came after it.
  const lastBot = [...(await recentBotReplies(conversation.id))].reverse().find((r) => /\/products\//.test(r) || (r.match(/\*[^*\n]{4,}\*/g) ?? []).length >= 2) ?? "";
  // After "would you like to order one of them, or both?", a bare yes means nothing yet: they are asked which.
  if (/order one of them, or both|or say \*both\* to order/i.test(lastBot) && !(await db.checkoutDraft.findFirst({ where: { conversationId: conversation.id, step: { in: ["ASK_VARIANT", "ASK_QTY", "ASK_DETAILS", "CONFIRM"] } } }))) {
    const shown = await shownProducts(tools, await recentBotReplies(conversation.id));
    const which = message.match(/^\s*([12])\s*$/)?.[1];
    if (shown.length >= 2 && /^\s*(?:yes|yeah|yep|sure|ok(?:ay)?|please|haan|han|ji)\b/i.test(message)) {
      const text = `Of course! Which would you like to order?\n\n${shown.map((p, i) => `${i + 1}. *${nameOf(p.title)}*`).join("\n")}\n\nReply with the number, or say *both* to order them together. 😊`;
      await recordTurn(conversation.id, message, "reply", text);
      await send(text);
      return true;
    }
    if (shown.length >= 2 && which && shown[Number(which) - 1]) message = `I want to buy "${nameOf(shown[Number(which) - 1]!.title)}"`;
  }
  const checkoutMessage = /^\s*(?:both|all(?:\s+of\s+them)?|dono|sab|these(?:\s+two)?)\b/i.test(message) && /\/products\/|\*[^*\n]{4,}\*/.test(lastBot) ? `I want to buy ${message}` : message;
  const checkout = await advanceCheckout({ conversationId: conversation.id, phone: contact.phone, storeUrl: await getStoreUrl(), extract, name: contact.name, liveStock: (variantId) => liveStock(contact.workspaceId, variantId) }, checkoutMessage, () => productsFromMessage(tools, checkoutMessage, lastBot));
  if (checkout) {
    await recordTurn(conversation.id, message, "reply", checkout.text);
    if (checkout.handoff) await assistantHandOff(conversation, send, checkout.text);
    else {
      await db.conversation.update({ where: { id: conversation.id }, data: { botStep: null, state: "BOT" } });
      await send(checkout.text);
    }
    return true;
  }

  // The small human parts of a chat ("thanks", "ok", "bye", "are you a bot?", a second "hi") need no model and no wait.
  const recent = await recentBotReplies(conversation.id);
  const talk = smallTalkReply(message, { firstName: contact.name?.split(" ")[0] ?? null, recentReplies: recent, greeted: recent.length > 0 });
  if (talk) {
    await recordTurn(conversation.id, message, "reply", talk);
    await db.conversation.update({ where: { id: conversation.id }, data: { botStep: null, state: "BOT" } });
    await send(talk);
    return true;
  }

  if (needsPerson(message)) {
    await recordTurn(conversation.id, message, "safe");
    await assistantHandOff(conversation, send, "That's something our team should handle personally. Connecting you now. 🙏");
    return true;
  }
  // The store's own rules (COD, payment, delivery time, returns...) are answered only from what the owner wrote or
  // taught; with nothing written on the topic the model says so honestly instead of guessing.
  const gap = policyGap(message, knowledgeIsUsable(ai.template, AI_KNOWLEDGE_PLACEHOLDER) ? ai.template : "");
  const knowledgeGap = gap && ((await tools.learned?.(message)) ?? []).length === 0 ? gap : undefined;

  // A small model answers one message at a time: past a limit or a queue the menu answers at once instead of a long wait.
  if (!takeAssistantTurn(contact.id) || !beginAssistantCall()) return false;

  let modelWork: Promise<unknown> | null = null;
  let cancelled = false;
  let outcome: AssistantOutcome;
  let result: AssistantResult;
  try {
    const [stores, workspace, history, storeUrl] = await Promise.all([
      db.shopifyStore.findMany({ select: { domain: true } }),
      db.workspace.findUnique({ where: { id: contact.workspaceId } }),
      assistantHistory(conversation.id, message),
      getStoreUrl(),
    ]);
    const knowledge = knowledgeIsUsable(ai.template, AI_KNOWLEDGE_PLACEHOLDER) ? ai.template : "";
    const chatText = [...history.map((h) => h.text), message].join("\n");
    // A new customer who only says hello gets a short, professional welcome with the store's name.
    const visitStart = await sessionStart(conversation.id);
    if (isGreetingOnly(message) && (await db.message.count({ where: { conversationId: conversation.id, direction: "OUT", ...(visitStart ? { createdAt: { gte: visitStart } } : {}) } })) === 0) {
      const welcome = welcomeMessage(workspace?.name ?? "our store", contact.name?.split(" ")[0] ?? null);
      await recordTurn(conversation.id, message, "reply", welcome);
      await db.conversation.update({ where: { id: conversation.id }, data: { botStep: null, state: "BOT" } });
      await send(welcome);
      return true;
    }

    // The customer hears what is being done as soon as the answer is slow (a few seconds), then the answer itself.
    const startedAt = Date.now();
    let analysis = null as Analysis | null;
    const work = runAssistant(
        model,
        { storeName: workspace?.name ?? "the store", storeUrl, firstName: contact.name?.split(" ")[0] ?? null, knowledge, history, message, tools, searchWords, knowledgeGap, alreadyShared: (productId) => detailsAlreadySent(conversation.id, productId), contextProductId: async () => (await db.checkoutDraft.findUnique({ where: { conversationId: conversation.id } }))?.productId ?? null, shownProducts: async () => shownProducts(tools, await recentBotReplies(conversation.id)) },
        {
          check: (reply, facts, honest) => {
            const checked = checkReply(reply, {
              // Links: the store's own addresses, ones the owner wrote, and ones in the facts (courier tracking pages).
              allowedHosts: [...stores.map((s) => s.domain), ...(storeUrl ? [new URL(storeUrl).hostname] : []), ...hostsIn(knowledge), ...hostsIn(facts)],
              // Phone numbers, emails and promises must come from the owner's text or the facts.
              knowledge: `${knowledge}\n${facts}`,
              // Numbers must come from there too, or from the chat itself (what the customer and the assistant already said).
              sources: `${knowledge}\n${facts}\n${chatText}`,
              // Without any looked-up fact, a real question must be answered from the store info alone (greetings are free).
              mustComeFrom: !honest && facts.trim() === "" && substantive(message) ? knowledge : undefined,
            });
            return checked.ok ? null : problemWith(checked.reason);
          },
          isCancelled: () => cancelled,
          // Stop trying again with time left only for a short honest answer, so a slow model never runs out the clock.
          deadline: startedAt + AI_TIMEOUT_MS,
          onAnalysed: (a) => {
            analysis = a;
          },
        },
      );
    modelWork = work;
    result = await withAck(withTimeout(work, AI_TIMEOUT_MS), async () => send(ackMessage(message, analysis, await recentBotReplies(conversation.id))));
    outcome = result.outcome;
  } catch (err) {
    cancelled = true; // nobody is waiting any more: a queued or rewriting model call is dropped
    console.warn(`[assistant] unavailable, using the menu instead: ${err instanceof Error ? err.message : "unknown error"}`);
    // Say why on the dashboard too (model missing, out of memory, too slow), so nobody has to read the server log.
    // A swap or timeout cancels the answer in flight: expected, not a problem to report.
    if (!/cancelled|disposed/i.test(err instanceof Error ? err.message : "")) await recordAssistantError(err);
    await recordTurn(conversation.id, message, "menu");
    assistantErrorShowing = true;
    // No model at all: the numbered menu is the answer. A model that was too slow or hit a problem on THIS message:
    // a short apology (the welcome menu in the middle of a conversation is the wrong reply).
    if (/not downloaded/i.test(err instanceof Error ? err.message : "")) return false;
    await send(AI_RETRY);
    return true;
  } finally {
    // The slot is freed when the model really stops, not when we stop waiting for it (or a slow model would pile up work).
    if (modelWork) void modelWork.then(endAssistantCall, endAssistantCall);
    else endAssistantCall();
  }

  {
    // The model answered, so whatever problem the dashboard was showing is over.
    if (assistantErrorShowing) {
      assistantErrorShowing = false;
      await clearAssistantError();
    }

    if (outcome.kind === "reply") {
      await db.conversation.update({ where: { id: conversation.id }, data: { botStep: null, state: "BOT" } });
      // "I don't have that detail" is recorded as a question nobody has answered yet (the owner can teach it).
      await recordTurn(conversation.id, message, outcome.gap ? "unsure" : "reply", outcome.reply);
      // Remember the product this answer was about: "yes" or "I'll take it" next means this one.
      if (result.focus?.id) await rememberProduct(conversation.id, result.focus.id, Boolean(result.offeredCheckout) && !outcome.gap);
      await send(outcome.reply);
    } else if (outcome.kind === "handoff") {
      await recordTurn(conversation.id, message, "handoff");
      await assistantHandOff(conversation, send, AI_HANDOFF);
    } else {
      console.warn(`[assistant] handing over to a person: ${outcome.reason}`);
      await recordTurn(conversation.id, message, "unsure");
      await assistantHandOff(conversation, send, AI_NOT_SURE);
    }
    return true;
  }
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

/**
 * Entry point for every inbound customer message. Photos and files arrive as a marker such as "[image]".
 */
export async function handleInbound(contact: Contact, initial: Conversation, text: string) {
  // Limited to a list of numbers (team testing): any other number is left alone. The message is already saved, so a
  // person can read and answer it on the dashboard.
  if (!(await isAutomated(contact.phone))) return;
  const word = norm(text);
  const send = sequencer(contact.id);
  let conversation = initial;
  const isAttachment = /^\[[a-z]+\]$/.test(word);

  if (word === "stop" || word === "unsubscribe") {
    await db.contact.update({ where: { id: contact.id }, data: { optedIn: false, optOutAt: new Date() } });
    await send("You've been unsubscribed from promotional messages. Reply START anytime to opt back in.");
    return;
  }
  if (word === "start") {
    await db.contact.update({ where: { id: contact.id }, data: { optedIn: true, optOutAt: null } });
    await send("Welcome back! You're subscribed again.");
    return;
  }

  // The first message after a long silence is a new visit: nothing of the old talk is carried into it.
  if (await startedFresh(conversation.id)) {
    await startFresh(conversation.id);
    conversation = { ...conversation, state: "BOT", botStep: null };
  }

  // An agent is chatting: the bot stays quiet.
  if (conversation.state === "HUMAN") return;

  // Waiting for an agent: quiet too, except that "menu" lets the customer go back to the options.
  if (conversation.state === "NEEDS_HUMAN") {
    if (word !== "menu") return;
    await db.conversation.update({ where: { id: conversation.id }, data: { state: "BOT", botStep: null } });
    conversation = { ...conversation, state: "BOT", botStep: null };
  }

  const ctx: Ctx = { contact, conversation, send };

  if (!isAttachment && (await handleCodReply(contact, text, send))) return;

  const idle = Date.now() - conversation.lastMessageAt.getTime() > IDLE_RESET_MS;
  const step = idle ? null : conversation.botStep;
  const inMenu = step === "MENU";
  const topic = topicOf(step);

  if (word === "agent" || word === "human") return handOff(conversation, send);

  // With the AI assistant switched on and its model ready, it takes the conversation; otherwise the menu below does.
  if (!isAttachment) await rateLastTurn(conversation.id, text);
  if (!isAttachment && (await tryAssistant(ctx, text))) return;

  const option = OPTIONS.find((o) => o.key === word);
  if (option && (inMenu || topic)) return OPTION_HANDLERS[option.key](ctx);

  const isGreetingWord = ["hi", "hii", "hello", "hey", "menu", "start over"].includes(word);

  // The bot just asked for details (bulk, custom, price...): this message, a photo included, is the customer's answer.
  if (topic && !isGreetingWord) return captureDetails(ctx, topic);

  // A stray photo or file with no question: leave it for the team to see in the Inbox.
  if (isAttachment) return;

  // Already in the menu but the message isn't an option or a greeting: say how to answer instead of repeating the whole greeting.
  if (inMenu && !isGreetingWord) {
    await send(menuHint());
    return;
  }

  // Greeting switched off: stay quiet and leave the message (unread) for an agent in the Inbox.
  if (!(await sendGreeting(contact, send))) return;
  await db.conversation.update({ where: { id: conversation.id }, data: { botStep: "MENU", state: "BOT" } });
}
