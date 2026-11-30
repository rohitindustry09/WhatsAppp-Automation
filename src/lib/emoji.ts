import { indianPrices } from "./store-topic";

/**
 * Emojis for the assistant's replies, chosen by plain code so they always fit what the reply is about.
 *
 * A small model picks emojis at random (a 😊 on bad news, a 🎉 on a delivery question), so it is told not to write
 * any; whatever it writes anyway is removed, and one emoji that matches the topic is added back, plus a friendly 😊
 * after an opening "Sure!". Lines that carry a link marker (🔗) are left alone.
 */
const EMOJI = /(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[‍️⃣])+/gu;
/** An opening word like "Sure!" on its own: it gets the friendly face. */
const OPENER = /^(?:sure|certainly|of course|absolutely|happy to help|great choice|welcome)[!.]?$/i;

export const stripEmoji = (text: string): string =>
  text
    .split("\n")
    .map((line) => (line.trim().startsWith("🔗") ? line : line.replace(EMOJI, "").replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([,.!?])/g, "$1").replace(/[ \t]+$/g, "")))
    .join("\n");

interface Topic {
  emoji: string;
  /** Matched against the reply (what is actually being said) */
  says: RegExp;
}

// The first topic that matches wins, so the order is from most to least specific.
const TOPICS: Topic[] = [
  { emoji: "😔", says: /\b(?:sold out|out of stock|unavailable|not available|no longer available|sorry)\b/i },
  { emoji: "🛒", says: /\b(?:checkout|cart|place (?:an |the )?order|order summary)\b/i },
  { emoji: "📦", says: /\b(?:tracking|track(?:ed)?|awb|shipped|dispatched|out for delivery|on its way|being prepared)\b/i },
  { emoji: "🚚", says: /\b(?:deliver(?:y|ed|s)?|shipping|ships?|working days|dispatch)\b/i },
  { emoji: "🔄", says: /\b(?:return(?:s|ed)?|refund|exchange|replacement)\b/i },
  { emoji: "🙏", says: /\b(?:our team|connect(?:ing)? you|team will|personally|apologi[sz]e)\b/i },
  { emoji: "🪔", says: /\b(?:diya|deepak|aarti|oil lamp|lamp)\b/i },
  { emoji: "🙏", says: /\b(?:idol|murti|statue|ganesh\w*|lakshmi|laxmi|shiva|shivling|krishna|hanuman|durga|vishnu|saraswati|puja|pooja|havan|mandir|temple|ritual)\b/i },
  { emoji: "🛍️", says: /\b(?:in stock|price|₹|product|collection|available)\b/i },
  { emoji: "😊", says: /\b(?:thank|welcome|glad|happy|pleasure|help)\b/i },
];

/** The one emoji that fits what a reply says, or the friendly default. */
export function topicEmoji(reply: string): string {
  for (const topic of TOPICS) if (topic.says.test(reply)) return topic.emoji;
  return "😊";
}

/**
 * The reply with its emojis replaced by fitting ones: a 😊 after an opening "Sure!", and one emoji for the topic at the
 * end of the last paragraph. Short answers get just the topic emoji.
 */
export function withFittingEmoji(reply: string): string {
  const body = indianPrices(stripEmoji(reply).trim());
  if (!body) return body;

  const paragraphs = body.split(/\n{2,}/);
  if (paragraphs.length > 1 && OPENER.test(paragraphs[0] ?? "")) paragraphs[0] = `${paragraphs[0]} 😊`;

  const last = paragraphs.length - 1;
  // A list is not a sentence to hang an emoji on: it goes on the closing line, which is the last paragraph.
  const final = paragraphs[last] ?? "";
  if (!final.trim().startsWith("•") && !final.trim().startsWith("🔗")) {
    paragraphs[last] = `${final.replace(/[ \t]+$/, "")} ${topicEmoji(body)}`;
  }
  return paragraphs.join("\n\n");
}
