/**
 * The assistant's first message to a brand-new customer who only says hello: a short, professional welcome with the
 * store's name. Fixed text (no model), so it is instant and always the same quality.
 */

const NAME_TOKEN = "{{name}}";

/** First words of a message that only greets: "hi", "hello there", "good morning". A real question is answered instead. */
const GREETING = /^(?:hi+|hii+|hello+|hey+|hlo|helo|hola|yo|namaste|namaskar|salam|gm|good\s*(?:morning|afternoon|evening)|start)$/i;
const GREETING_FILLER = new Set(["there", "sir", "madam", "mam", "ji", "team", "bhai", "all", "everyone", "dear", "friend", "again"]);

export function isGreetingOnly(text: string): boolean {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0 || words.length > 4) return false;
  const [first = "", second = ""] = words;
  const joined = first === "good" && second ? `${first} ${second}` : first;
  if (!GREETING.test(joined)) return false;
  return words.slice(joined.includes(" ") ? 2 : 1).every((w) => GREETING_FILLER.has(w));
}

/** The welcome with the customer's first name in, or "there" when it is not known. */
export function welcomeMessage(storeName: string, firstName: string | null): string {
  // The store name is written as one word, the way it is branded: "The Brass Town" -> "TheBrassTown".
  const brand = storeName.replace(/\s+/g, "");
  const text = `Hi ${NAME_TOKEN}! 👋 Welcome to *${brand}*.\nHow can we help you today?`;
  return text.split(NAME_TOKEN).join(firstName?.trim() || "there");
}
