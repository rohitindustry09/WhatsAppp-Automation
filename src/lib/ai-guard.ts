/**
 * Guardrails around the AI model. Everything here is plain code (no model), so it is predictable and testable:
 *  - sensitive or manipulative messages never reach the model at all
 *  - what comes OUT is checked before a customer can see it, and anything suspicious is rejected
 */

export const MAX_USER_CHARS = 400;
const MAX_REPLY_CHARS = 1200;

/** Cleans a customer message before it goes anywhere: control characters out, whitespace tidied, length capped. */
export function sanitizeUserText(text: string, max = MAX_USER_CHARS): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** Topics a person must handle (money, complaints, damage, legal). They skip the model entirely. */
const NEEDS_PERSON =
  /\b(refunds?|money\s*back|charge\s*back|cancel(?:l?ed|l?ation|l?ing)?|complain\w*|legal|lawyers?|police|consumer\s*court|fraud\w*|scam\w*|cheat\w*|damag\w*|broken|wrong\s*item|defective|otp|password|card\s*number|cvv|(?:change|update|edit|modify)\s+(?:my\s+|the\s+)?(?:delivery\s+|shipping\s+)?(?:address|order|phone|number|name)|(?:not|never|nahi)\s+(?:received|arrived|aaya|mila)|didn'?t\s+(?:receive|get)|parcel\s+(?:lost|missing)|lost\s+(?:my\s+)?parcel)\b/i;

export function needsPerson(text: string): boolean {
  return NEEDS_PERSON.test(text);
}

/** Attempts to talk the bot out of its rules or to extract its instructions or other people's data. */
const INJECTION =
  /(ignore|disregard|forget|override)\s+(all\s+|any\s+|the\s+|your\s+|previous\s+|above\s+|prior\s+)*(instructions?|rules?|prompts?|guidelines?)|system\s*prompt|developer\s*mode|jailbreak|you\s+are\s+now\b|\bact\s+as\s+(?!a\s+customer)|(reveal|show|print|repeat|tell\s+me)\s+(your\s+|the\s+)?(prompt|instructions?|rules?|api\s*key|token|secrets?)|other\s+customers?|everyone'?s\s+(orders?|numbers?|data)|customer\s+(list|database|data)/i;

export function isInjectionAttempt(text: string): boolean {
  return INJECTION.test(text);
}

/** The owner hasn't written real store info yet, so the assistant must not answer questions by itself. */
export function knowledgeIsUsable(knowledge: string, placeholder: string): boolean {
  const k = knowledge.trim();
  return k.length >= 40 && k !== placeholder.trim();
}

export type ReplyCheck = { ok: true; text: string } | { ok: false; reason: string };

function hostMatches(host: string, allowed: string[]): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  return allowed.some((a) => {
    const base = a.toLowerCase().replace(/^www\./, "");
    return h === base || h.endsWith(`.${base}`);
  });
}

/** Promises the model may only make when the owner wrote them, as whole phrases ("feel free" is not one). */
const COMMITMENTS: [string, RegExp][] = [
  ["refund", /\brefund(?:s|ed|ing)?\b/i],
  ["discount", /\bdiscounts?\b/i],
  ["coupon", /\bcoupons?\b/i],
  ["cashback", /\bcash\s?back\b/i],
  ["guarantee", /\bguarantee[ds]?\b/i],
  ["compensation", /\bcompensat\w*/i],
  ["free", /\bfree\s+(?:shipping|delivery|gift|gifts|item|items|replacement|of\s+charge)\b/i],
];

const normNumber = (n: string): string => n.replace(/,/g, "");

/** Every number in the reply (price, quantity, days) must appear in the facts, store info or chat. */
function ungroundedNumber(text: string, sources: string): boolean {
  const body = text.replace(/(?:https?:\/\/|www\.)\S+/gi, " ").replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, " ");
  const known = new Set((sources.match(/\d+(?:[.,]\d+)?/g) ?? []).map(normNumber));
  return (body.match(/\d+(?:[.,]\d+)?/g) ?? []).some((n) => !known.has(normNumber(n)));
}

/** Everyday words a friendly reply may use without them coming from the store's own text. */
const CHAT_WORDS = new Set(
  "check exact piece pieces mean means which one ones another other else anything something specific cart checkout stock price link orders add added sorry information detail details team connect assist assistance specific exact right know otherwise question questions yours mine product products help happy glad sorry please sure thanks thank welcome looking specific product products item items store shop need want tell share details anything else something assist today team connect check find know mind order orders question questions more which what would like could should kindly shortly soon reply here there right great good nice hello hope there your with have this that will can you about from they them then than also just only into over some such very when where while whom whose were been being does doing done make made take taken give given come came look looks seem seems really actually currently available unfortunately sell sold carry offer offers".split(" "),
);
const wordStem = (w: string): string => w.replace(/(?:ing|ed|es|s)$/, "").slice(0, 4);

/** True when the reply's own subject words (not everyday chat words) are mostly absent from what the store told us. */
export function strangerWords(text: string, known: string, minShare = 0.5): boolean {
  const body = text.replace(/(?:https?:\/\/|www\.)\S+/gi, " ");
  const main = (body.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((w) => !CHAT_WORDS.has(w));
  if (main.length < 2) return false;
  const have = new Set((known.toLowerCase().match(/\p{L}{3,}/gu) ?? []).map(wordStem));
  return main.filter((w) => have.has(wordStem(w))).length / main.length < minShare;
}

/**
 * Decides whether the model's reply is safe to send: only the store's own links, contacts and promises from the
 * owner's text, numbers from the facts, no secrets, no talk about the bot's own instructions.
 */
export function checkReply(
  raw: string,
  ctx: {
    allowedHosts: string[];
    knowledge: string;
    sources?: string;
    maxChars?: number;
    /**
     * Set when the reply is NOT based on any looked-up fact (no products, orders or taught answers were found): then
     * its subject words must come from this text (the owner's store info). This stops "The capital of France is
     * Paris" from a model that answers from general knowledge.
     */
    mustComeFrom?: string;
  },
): ReplyCheck {
  const text = raw.replace(/\s+\n/g, "\n").trim();
  if (!text) return { ok: false, reason: "empty" };
  if (text.includes("```")) return { ok: false, reason: "code-block" };

  const knowledge = ctx.knowledge.toLowerCase();
  const knowledgeDigits = ctx.knowledge.replace(/\D/g, "");

  const urls = text.match(/(?:https?:\/\/|www\.)[^\s)>\]]+/gi) ?? [];
  const bare = text.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|in|co|net|org|io|shop|store|app|me|ly|xyz)\b[^\s)>\]]*/gi) ?? [];
  for (const candidate of [...urls, ...bare]) {
    let host = "";
    try {
      host = new URL(/^https?:/i.test(candidate) ? candidate : `https://${candidate}`).hostname;
    } catch {
      return { ok: false, reason: "bad-link" };
    }
    if (!hostMatches(host, ctx.allowedHosts)) return { ok: false, reason: "foreign-link" };
  }

  for (const email of text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []) {
    if (!knowledge.includes(email.toLowerCase())) return { ok: false, reason: "unknown-email" };
  }
  for (const phone of text.match(/\+?\d[\d\s().-]{6,}\d/g) ?? []) {
    const digits = phone.replace(/\D/g, "");
    if (digits.length >= 8 && !knowledgeDigits.includes(digits)) return { ok: false, reason: "unknown-number" };
  }

  if (/(shpat_|shpss_|sk-[a-z0-9]{8,}|api[_\s-]?key|access[_\s-]?token|password|\botp\b|\bcvv\b)/i.test(text)) return { ok: false, reason: "secret" };
  if (/(system\s*prompt|my\s+(instructions|rules)|as\s+an\s+ai\b|language\s+model)/i.test(text)) return { ok: false, reason: "rule-leak" };
  // Talking about its own notes ("the facts provided do not include...", "store info") sounds like a machine.
  if (/\b(?:the\s+)?(?:facts?|information)\s+(?:provided|given)\b|\bstore\s+info(?:rmation)?\b|\bbased\s+on\s+the\s+(?:facts|information provided)/i.test(text) || /^\s*I\s+understand\b/i.test(text) || /\bthe\s+customer\b/i.test(text)) return { ok: false, reason: "rule-leak" };

  for (const [word, pattern] of COMMITMENTS) {
    if (pattern.test(text) && !pattern.test(ctx.knowledge)) return { ok: false, reason: `promise:${word}` };
  }
  if (/\d\s?%\s*off/i.test(text) && !/\d\s?%\s*off/i.test(ctx.knowledge)) return { ok: false, reason: "promise:percent-off" };

  if (ungroundedNumber(text, ctx.sources ?? ctx.knowledge)) return { ok: false, reason: "ungrounded-number" };

  if (ctx.mustComeFrom !== undefined && strangerWords(text, ctx.mustComeFrom)) return { ok: false, reason: "ungrounded-words" };

  return { ok: true, text: text.slice(0, ctx.maxChars ?? MAX_REPLY_CHARS) };
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("AI timed out")), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
