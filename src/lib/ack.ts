/**
 * The quick "I'm on it" message for a customer whose answer is taking a while (the AI model needs several seconds).
 * It is sent only when the real answer is not ready after a few seconds, and only once, and it is worded the way a
 * person would say it: short, warm, and different from the last one used in the chat.
 */
import { pickVariant } from "./smalltalk";

export interface Analysis {
  /** The product the message is about, when it is about one */
  focusTitle: string | null;
  /** They want to know about that product (details, a link), not one specific thing */
  detail: boolean;
  orderQuestion: boolean;
  /** The words they searched the catalogue with */
  query: string;
}

const PRODUCT = ["Sure, give me just a moment! 😊", "Of course, let me get that for you. 😊", "One moment, getting that ready for you! 😊", "On it, just a second. 😊"];
const ORDER = ["Let me check your order for you, one moment. 📦", "Checking your order status now, just a moment. 📦"];
const SEARCH = ["Let me look through our collection for you. 🔍", "Looking for the best match for you, one moment. 🔍"];
const BUYING = ["Of course, let me set that up for you. 🛒", "Sure, let me get your order started. 🛒"];
const DELIVERY = ["Let me check the delivery details for you. 🚚", "One moment, checking delivery for you. 🚚"];
const RETURNS = ["Let me check our return details for you. 🔄", "One moment, checking that for you. 🔄"];
const GENERAL = ["One moment, let me look into that for you. 😊", "Let me check that for you. 😊", "Just a moment, I'm on it. 😊"];
/** While the customer's delivery details are being read out of their message. */
const DETAILS = ["Thank you! Just a moment while I go through your details. 📍", "Got it, thank you! Checking your details now. 📍"];

const ALL = [...PRODUCT, ...ORDER, ...SEARCH, ...BUYING, ...DELIVERY, ...RETURNS, ...GENERAL, ...DETAILS];

/** What the customer is told while the answer is being prepared: matched to what they asked, never the one just used. */
export function ackMessage(message: string, a: Analysis | null, recent: string[] = []): string {
  const pick = (variants: string[]) => pickVariant(variants, recent);
  if (a?.focusTitle) return pick(PRODUCT);
  if (a?.orderQuestion || /\b(?:my order|track\w*|awb|order status|where is)\b/i.test(message)) return pick(ORDER);
  if (/\b(?:order|buy|purchase|checkout|check\s*out)\b/i.test(message)) return pick(BUYING);
  if (a?.query) return pick(SEARCH);
  if (/\b(?:deliver\w*|shipping|ship|dispatch)\b/i.test(message)) return pick(DELIVERY);
  if (/\b(?:return\w*|refund|exchange|replacement)\b/i.test(message)) return pick(RETURNS);
  return pick(GENERAL);
}

export const detailsAck = (recent: string[] = []): string => pickVariant(DETAILS, recent);

export const ACK_AFTER_MS = Number(process.env.ASSISTANT_ACK_MS ?? 4000);

/**
 * Runs `work`; if it is still going after `afterMs`, `sendAck` is called once (the answer follows when it is ready).
 * The message is never sent once the work has finished.
 */
export async function withAck<T>(work: Promise<T>, sendAck: () => Promise<unknown>, afterMs: number = ACK_AFTER_MS): Promise<T> {
  let finished = false;
  const timer = setTimeout(() => {
    if (!finished) void sendAck().catch(() => undefined);
  }, afterMs);
  try {
    return await work;
  } finally {
    finished = true;
    clearTimeout(timer);
  }
}

const KNOWN = new Set(ALL);

/** Is this one of the "I'm on it" messages? They are left out of the chat history the model sees. */
export const isAck = (text: string): boolean => KNOWN.has(text.trim());
