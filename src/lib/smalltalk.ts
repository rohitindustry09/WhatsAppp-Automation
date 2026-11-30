/**
 * The small, human parts of a conversation that need no model and no waiting: "thanks", "ok", "bye", "how are you",
 * "are you a bot?", a compliment, a second "hi". Each has several ways to be said, and the one used is never the one
 * just used, so the assistant doesn't sound like a machine repeating itself.
 *
 * Only whole, short messages with nothing else in them are answered here; anything with a question or a request in
 * it goes on to the assistant.
 */

export interface TalkContext {
  firstName: string | null;
  /** The assistant's recent replies in this chat, newest last: a way of saying it already used is skipped */
  recentReplies: string[];
  /** The customer has already been greeted in this chat */
  greeted: boolean;
}

const EMOJI_OR_SPACE = /[\s\p{Extended_Pictographic}️‍!.,]+/gu;
/** Words that can surround a thank-you without adding a request ("thanks a lot bro", "thank you so much sir"). */
const FILLER = new Set(["so", "much", "a", "lot", "very", "bro", "sir", "madam", "mam", "ji", "dear", "again", "really", "ever", "the", "for", "all", "your", "help", "now", "then", "buddy", "dude", "team"]);

const words = (text: string): string[] => text.toLowerCase().replace(EMOJI_OR_SPACE, " ").trim().split(/\s+/).filter(Boolean);
const onlyFiller = (ws: string[]): boolean => ws.every((w) => FILLER.has(w));

const THANKS = new Set(["thanks", "thank", "thankyou", "thanku", "thx", "ty", "tysm", "shukriya", "dhanyavad", "dhanyawad", "thnx", "thankss", "thanx", "you", "u"]);
const OK = new Set(["ok", "okay", "okk", "okkk", "k", "kk", "fine", "alright", "cool", "great", "nice", "perfect", "sure", "accha", "achha", "theek", "thik", "hai", "got", "it", "understood", "noted", "hmm", "hm"]);
const BYE = new Set(["bye", "byee", "goodbye", "tata", "ttyl", "gn"]);

const firstWordIn = (ws: string[], set: Set<string>): boolean => ws.length > 0 && ws.every((w) => set.has(w) || FILLER.has(w)) && ws.some((w) => set.has(w));

/** The first variant not used recently (cycling, so the same one does not come back straight away). */
export function pickVariant(variants: string[], recent: string[]): string {
  const used = (v: string) => recent.some((r) => r.trim() === v.trim());
  return variants.find((v) => !used(v)) ?? variants[recent.length % variants.length] ?? variants[0] ?? "";
}

const name = (ctx: TalkContext): string => (ctx.firstName ? `, ${ctx.firstName}` : "");

const THANKS_REPLIES = (ctx: TalkContext): string[] => [
  "You're most welcome! 😊 Is there anything else I can help you with?",
  `Happy to help${name(ctx)}! 😊 Let me know if you need anything else.`,
  "My pleasure! 🙏 Just message me anytime if you have more questions.",
  "Anytime! 😊 Feel free to ask if there's anything else you'd like to know.",
];
const OK_REPLIES = (): string[] => ["Great! 😊 Let me know if there's anything else you'd like to know.", "Perfect! I'm here if you need anything else. 😊", "Sounds good! Just message me whenever you're ready. 🙂"];
const BYE_REPLIES = (ctx: TalkContext): string[] => [`Thank you${name(ctx)}! Have a lovely day. 🙏`, "Take care! We're here whenever you need us. 😊", "Bye for now! Do message us anytime. 🙏"];
const HOW_ARE_YOU = ["I'm doing great, thank you for asking! 😊 How can I help you today?", "All good here, thanks for asking! 😊 What can I help you with?"];
const WHO_ARE_YOU = [
  "I'm the virtual assistant of the store. 😊 I can help you with our products, prices, orders and delivery, and our team is always here if you'd like to speak with a person.",
  "I'm the store's AI assistant. 😊 I can help with products, orders and delivery questions, and I can connect you with our team whenever you'd like.",
];
const COMPLIMENT_REPLIES = ["So glad you like it! 😊 Let me know if you'd like to order it or need any other details.", "Thank you, that's lovely to hear! 😊 I'm here if you'd like to know more or place an order."];
const HI_AGAIN = (ctx: TalkContext): string[] => [`Hi again${name(ctx)}! 😊 What can I help you with?`, "Hello again! 😊 How can I help?", `Welcome back${name(ctx)}! 😊 What would you like to know?`];

/** The reply to a message that is only small talk, or null when it is anything more. */
export function smallTalkReply(message: string, ctx: TalkContext): string | null {
  const text = message.trim();
  if (text.length === 0 || text.length > 60 || text.includes("?") && !/(?:how are you|are you (?:a )?(?:bot|robot|human|real|ai)|who are you)/i.test(text)) return null;
  const ws = words(text);
  if (ws.length === 0) return null;

  const pick = (variants: string[]) => pickVariant(variants, ctx.recentReplies);

  if (/^(?:how are you|how r u|how are u|kaise ho|kaise hain aap|how is it going|hows it going|how's it going)\b/i.test(text) && ws.length <= 5) return pick(HOW_ARE_YOU);
  if (/\b(?:are you (?:a )?(?:bot|robot|human|real person|real|ai|machine|chatbot)|who are you|bot ho|ai ho|kya aap bot)\b/i.test(text)) return pick(WHO_ARE_YOU);
  if (firstWordIn(ws, THANKS) && ws.some((w) => w !== "you" && w !== "u" && THANKS.has(w))) return pick(THANKS_REPLIES(ctx));
  if (ws.length <= 3 && firstWordIn(ws, BYE)) return pick(BYE_REPLIES(ctx));
  if (/^(?:ok(?:ay)?\s+)?(?:bye|good\s*night|see\s+you|take\s+care)\b/i.test(text) && ws.length <= 4) return pick(BYE_REPLIES(ctx));
  if (ws.length <= 3 && firstWordIn(ws, OK) && !onlyFiller(ws)) return pick(OK_REPLIES());
  if (ws.length <= 5 && /\b(?:beautiful|lovely|amazing|awesome|superb|wow|love\s+(?:it|this)|looks?\s+(?:great|good|nice)|so\s+nice|very\s+nice)\b/i.test(text) && !/\b(?:not|dont|don't|no)\b/i.test(text)) return pick(COMPLIMENT_REPLIES);
  if (ctx.greeted && /^(?:hi+|hii+|hello+|hey+|hlo|helo|hola|namaste|namaskar)\b/i.test(text) && ws.length <= 3) return pick(HI_AGAIN(ctx));
  return null;
}
