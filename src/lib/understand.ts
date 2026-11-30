/**
 * Understanding what a customer means, by the model, before anything is looked up.
 *
 * Wordlists ("similar", "alternatives"...) can never cover every way a person says something: "related products",
 * "anything like this?", "kuch aur dikhao". So the model reads the message first, in the light of the chat, and
 * says in one line of JSON what the customer wants. Plain code then does the looking up (read-only) and the checks.
 * The model never gets to act on this: it only labels the message, and anything it says that is not backed by the
 * customer's own words or the catalogue is dropped.
 *
 * When the model cannot be reached, is slow, or answers something unusable, the result is null and the older
 * word-based rules take over, so a customer is never left without an answer.
 */
import type { ChatModel } from "./ai-registry";
import { sanitizeUserText } from "./ai-guard";

export const INTENTS = ["similar", "find", "about_product", "order_status", "policy", "buy", "chat", "other"] as const;
export type Intent = (typeof INTENTS)[number];

export interface Understanding {
  intent: Intent;
  /** The message is about the product already being discussed (and names no other) */
  aboutCurrent: boolean;
  /** The product words the customer typed, lower case */
  keywords: string[];
  /** They want everything about the product (its description and details), not one fact */
  fullDetails: boolean;
  /** Which of the products the assistant just showed they mean: "all" (both), "other" (the one not discussed yet), "1", "2", "3", or "none" */
  refers: string;
}

/** The start of the instructions: lets a test double (and the worker) tell this kind of call from an answer. */
export const UNDERSTAND_MARK = "You read one message from a customer";

const SYSTEM = `${UNDERSTAND_MARK} of an online store on WhatsApp and decide what they want. You never answer them. Reply with ONE line of JSON and nothing else:
{"intent":"...","about_current":true,"full_details":false,"listed":"none","keywords":"..."}

intent is exactly one of:
- similar: wants OTHER products like the one being discussed (if they ask about the products just shown, it is about_product) (similar, related, alternatives, more like this, something else like it, other options, in any wording or language)
- find: looking for products, a kind of product, a collection, a budget or a size
- about_product: asks something about a product (price, size, weight, material, stock, details, a link)
- order_status: asks about their own order, tracking, or the payment or delivery of an order they placed
- policy: asks about the store's rules: delivery time, shipping, returns, refund, warranty, cash on delivery, payment methods, contact, offers
- buy: wants to buy or order, or asks how
- chat: greeting, thanks, small talk, or a question about the assistant itself
- other: anything else

about_current is true when the message is about the product being discussed ("it", "this one", "the price?", "related products") and names no different product.
listed matters only when "Products the assistant just showed" is given: "all" when they mean both or all of them ("both", "all of them", "the products you shared"), "1" / "2" / "3" for one by its number ("the second one"), "other" for "the other one" or "another one", otherwise "none".
full_details is true only when they want everything about the product (all details, a description, "tell me more") and not one fact such as its price or weight.
keywords: only the product words the customer typed (a god, an item, a material, a size, or a whole product name), lower case. Empty when they named nothing. Never invent a word.

Product being discussed: Brass Ganesha Idol
Customer: """can you show me related products?"""
{"intent":"similar","about_current":true,"full_details":false,"listed":"none","keywords":""}

Product being discussed: none
Customer: """do you have brass diyas under 1000"""
{"intent":"find","about_current":false,"full_details":false,"listed":"none","keywords":"brass diyas"}

Product being discussed: Brass Ganesha Idol
Customer: """how heavy is it"""
{"intent":"about_product","about_current":true,"full_details":false,"listed":"none","keywords":""}

Product being discussed: Brass Ganesha Idol
Customer: """give me more details"""
{"intent":"about_product","about_current":true,"full_details":true,"listed":"none","keywords":""}

Product being discussed: Brass Ganesha Idol
Products the assistant just showed: 1. Brass Lamp; 2. Brass Bell
Customer: """tell me more about both"""
{"intent":"about_product","about_current":false,"full_details":true,"listed":"all","keywords":""}

Product being discussed: Brass Ganesha Idol
Products the assistant just showed: 1. Brass Lamp; 2. Brass Bell
Customer: """can you tell me both related products with more info"""
{"intent":"about_product","about_current":false,"full_details":true,"listed":"all","keywords":""}

Product being discussed: Brass Lamp
Products the assistant just showed: 1. Brass Lamp; 2. Brass Bell
Customer: """and the other one too"""
{"intent":"about_product","about_current":false,"full_details":true,"listed":"other","keywords":""}

Product being discussed: Brass Lamp
Customer: """i think you are confused"""
{"intent":"chat","about_current":false,"full_details":false,"listed":"none","keywords":""}

Product being discussed: Brass Ganesha Idol
Customer: """show me something like this but in copper"""
{"intent":"similar","about_current":true,"full_details":false,"listed":"none","keywords":"copper"}

Product being discussed: none
Customer: """where is my order"""
{"intent":"order_status","about_current":false,"full_details":false,"listed":"none","keywords":""}

Product being discussed: Brass Lamp
Customer: """kitne din me delivery hoga"""
{"intent":"policy","about_current":false,"full_details":false,"listed":"none","keywords":""}

Product being discussed: Brass Lamp
Customer: """i want to take it"""
{"intent":"buy","about_current":true,"full_details":false,"listed":"none","keywords":""}`;

const MAX_KEYWORDS = 8;
const MAX_TOKENS = 60;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The model's line turned into a checked Understanding, or null when it is not one. */
export function parseUnderstanding(raw: string, message: string): Understanding | null {
  const json = raw.match(/\{[^{}]*\}/)?.[0];
  if (!json) return null;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const intent = typeof v.intent === "string" ? (v.intent.trim().toLowerCase() as Intent) : null;
  if (!intent || !INTENTS.includes(intent)) return null;
  const typed = new Set(wordsOf(message));
  const stem = (w: string): string => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
  const typedStems = new Set([...typed].map(stem));
  // Only words the customer really typed count: the model cannot slip a product name of its own into the search.
  const keywords = wordsOf(typeof v.keywords === "string" ? v.keywords : "")
    .filter((w) => typed.has(w) || typedStems.has(stem(w)))
    .slice(0, MAX_KEYWORDS);
  return { intent, aboutCurrent: v.about_current === true || v.about_current === "true", keywords, fullDetails: v.full_details === true || v.full_details === "true", refers: typeof v.listed === "string" && /^(?:all|other|[1-3])$/.test(v.listed.trim().toLowerCase()) ? v.listed.trim().toLowerCase() : "none" };
}

export interface UnderstandInput {
  message: string;
  /** The name of the product being discussed, when there is one */
  currentProduct: string | null;
  /** What the assistant said last, so a short "yes" or "that one" can be read in context */
  lastReply: string;
  /** The names of the products the assistant just showed (in the order shown), so "both" or "the second one" can be read */
  shown?: string[];
  isCancelled?: () => boolean;
  /** Give up after this many milliseconds (the answer is worth more than a perfect reading) */
  timeoutMs?: number;
}

export async function understandMessage(model: ChatModel, input: UnderstandInput): Promise<Understanding | null> {
  const message = sanitizeUserText(input.message.replace(/https?:\/\/\S+/gi, " ").trim(), 300);
  if (!message) return null;
  const last = input.lastReply.replace(/https?:\/\/\S+/gi, " ").replace(/\s+/g, " ").trim().slice(0, 160);
  const shown = (input.shown ?? []).slice(0, 3);
  const user = [`Product being discussed: ${input.currentProduct ?? "none"}`, shown.length ? `Products the assistant just showed: ${shown.map((n, i) => `${i + 1}. ${n}`).join("; ")}` : "", last ? `Assistant's last message: ${last}` : "", `Customer: """${message}"""`].filter(Boolean).join("\n");
  try {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), input.timeoutMs ?? 15_000).unref?.());
    const raw = await Promise.race([model.complete({ system: SYSTEM, user, maxTokens: MAX_TOKENS, lane: "understand", cancelled: input.isCancelled }), timeout]);
    return raw ? parseUnderstanding(raw, message) : null;
  } catch {
    return null;
  }
}
