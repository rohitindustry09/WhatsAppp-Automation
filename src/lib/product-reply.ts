/**
 * The answer to "tell me about this product": built by plain code from the store's own product page data (title,
 * price, stock, description, dimensions and other metafields), so it is always laid out the same professional way and
 * never says anything the store did not. The model only adds one short follow-up question at the end.
 */
import type { ProductHit } from "./assistant";
import { SKIP_LABEL } from "./metafields";

const MAX_BULLETS = 12;
const MAX_BULLET_CHARS = 160;
const FALLBACK_CLOSING = "Would you like help choosing, or do you have any other questions about it?";

/** Lines that sell instead of inform. Left out of what a customer is sent. */
const PROMO = /\b(?:add to cart|buy now|shop now|order now|click here|visit our|hurry|limited stock|% off|discount|coupon|free shipping|cod available|best price|lowest price|explore more|discover our|view all|pair (?:this|it) with|explore (?:our|the|more)|check out|you may also|also available|combine (?:this|it) with|visit)\b/i;

/** A request for details, or just a link / the product name on its own. Specific questions ("how heavy is it?") go to the model. */
const DETAIL_INTENT = /\b(?:details?|about|more info|information|info|describe|description|specifications?|specs|features?|tell me|jankari|batao|bataiye|btao)\b/i;
const SPECIFIC_QUESTION = /\b(?:price|cost|how much|kitna|kitne|stock|available|delivery|ship|shipping|return|refund|cod|weight|heavy|size|dimension|height|width|material|made of|colou?r|warranty)\b/i;

export function isDetailRequest(message: string, hasLink: boolean): boolean {
  const withoutLinks = message.replace(/https?:\/\/\S+/gi, " ").trim();
  if (hasLink && withoutLinks.length < 4) return true; // only a link
  return DETAIL_INTENT.test(withoutLinks) && !SPECIFIC_QUESTION.test(withoutLinks);
}

const squash = (text: string): string => text.replace(/[​-‍﻿]/g, "").replace(/[ \t]+/g, " ").replace(/ +([,.;:!?])/g, "$1").trim();

function toSentence(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("।"), cut.lastIndexOf("."));
  return end > max * 0.4 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`;
}

const isShouting = (line: string): boolean => {
  const letters = line.replace(/[^A-Za-z]/g, "");
  return letters.length > 12 && letters === letters.toUpperCase();
};

/** "Material: Brass" or "• Material - Brass" as [label, value]; anything else is prose. */
function keyValue(line: string): [string, string] | null {
  const m = line.replace(/^[•*\-–]\s*/, "").match(/^([^:–—-]{2,32}?)\s*[:–—-]\s+(.{1,}?)$/);
  return m && m[1] && m[2] && !/[.!?]$/.test(m[1]) ? [squash(m[1]), squash(m[2])] : null;
}

interface Parts {
  paragraphs: string[];
  bullets: [string, string][];
}

/** "11 CM" -> "11 cm", "450 Gram" -> "450 g": the store's own shouting units, tidied. */
function tidyUnits(text: string): string {
  return text
    .replace(/(\d)\s*(?:CM|Cm)\b/g, "$1 cm")
    .replace(/(\d)\s*(?:MM|Mm)\b/g, "$1 mm")
    .replace(/(\d)\s*(?:KG|Kg|Kgs|KGS)\b/g, "$1 kg")
    .replace(/(\d)\s*(?:Grams?|GRAMS?|GMS?|Gms?)\b/g, "$1 g")
    .replace(/(\d)\s*(?:INCH|INCHES|Inch)\b/g, "$1 inches")
    .replace(/\s+:/g, ":");
}

const cutValue = (value: string): string => toSentence(tidyUnits(squash(value)), MAX_BULLET_CHARS);

/** The store's own description and details, split into what to read as sentences and what to list. */
export function describe(p: ProductHit): Parts {
  const bullets: [string, string][] = [];
  const seen = new Set<string>();
  const add = (label: string, value: string) => {
    if (label && SKIP_LABEL.test(label)) return;
    const id = (label || value).toLowerCase();
    if (!value || seen.has(id) || bullets.length >= MAX_BULLETS) return;
    seen.add(id);
    bullets.push([label, cutValue(value)]);
  };

  // The store's structured details first (dimensions, material and every other metafield on the product page).
  for (const line of (p.specs ?? "").split("\n")) {
    const kv = keyValue(line);
    if (!kv) continue;
    const items = kv[1].split(/\s*(?:;|•)\s*/).filter(Boolean);
    const pairs = items.map((i) => keyValue(i)).filter((pair): pair is [string, string] => Boolean(pair));
    // A value that is itself a list ("Dimension & Weight; - Height : 13 CM; - Width : 10 CM") becomes one bullet per item.
    if (items.length > 1 && pairs.length >= 2) for (const pair of pairs) add(pair[0], pair[1]);
    else add(kv[0], kv[1]);
  }
  if (p.type) add("Type", p.type);
  if (p.vendor) add("Brand", p.vendor);

  // A bullet sign alone on a line belongs to the line after it.
  const raw = (p.description ?? "").replace(/^[ \t]*[•*-][ \t]*\n+/gm, "• ").split("\n");
  const paragraphs: string[] = [];
  let inFeatures = false;
  for (const rawLine of raw) {
    const line = squash(rawLine);
    if (line.length < 3 || PROMO.test(line) || isShouting(line)) continue;
    const listed = /^[•*\-–]\s*/.test(line);
    const text = line.replace(/^[•*\-–]\s*/, "");
    const kv = keyValue(line);
    if (!listed && /^[^.!?]{3,40}:$/.test(line)) {
      inFeatures = /features?|highlights?|specifications?|details?|benefits?|includes?/i.test(line);
      continue;
    }
    if (kv && (listed || line.length < 90)) add(kv[0], kv[1]);
    else if (listed) {
      if (inFeatures && text.length >= 15) add("", text);
    } else if (line.length >= 25) {
      // Selling sentences inside a paragraph ("Pair this with our...") are dropped, the rest is kept.
      const kept = line.split(/(?<=[.!?])\s+/).filter((sentence) => !PROMO.test(sentence)).join(" ");
      if (kept.length >= 25) paragraphs.push(kept);
    }
  }
  return { paragraphs, bullets };
}

/** One short, friendly question from the model: anything long, with a link, or not a question is dropped for the fixed one. */
export function cleanClosing(raw: string | null): string {
  const first = squash((raw ?? "").replace(/<\|[^|>]*\|>/g, "").split("\n").find((l) => l.trim()) ?? "");
  const sentence = first.match(/[^.!?]*\?/)?.[0]?.trim() ?? "";
  const ok = sentence.length >= 12 && sentence.length <= 200 && !/https?:|www\.|\d|₹/.test(sentence) && !PROMO.test(sentence);
  return ok ? sentence : FALLBACK_CLOSING;
}

const rupees = (price: string): string => {
  const n = Number(price);
  return `₹${Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(2)) : price}`;
};

const MAX_SHORT_BULLETS = 7;
const MAX_SHORT_VALUE = 60;
/** Labels that add nothing to a short answer (already in the name, or back-office wording). */
const REDUNDANT_LABEL = /^(?:item|type|brand|product|name|title)$/i;
/** The only details a product message carries besides price and stock, in this order. */
const ORDER = ["weight", "height", "width", "depth", "length", "breadth", "diameter", "thickness"];
const MEASURE_ONLY = /^(?:weight|height|width|depth|length|breadth|diameter|thickness)$/i;

/** "Made from high-quality solid brass, ensuring durability" -> "Made from high-quality solid brass" */
const firstClause = (value: string): string => (value.split(/\s*(?:,|;|\.\s|—|–)\s*/)[0] ?? value).trim();

/** Short, scannable "label: value" lines: the details a customer asks about first, no sentences. */
function shortDetails(p: ProductHit): [string, string][] {
  const clean = describe(p).bullets
    .filter(([label]) => label !== "" && !REDUNDANT_LABEL.test(label) && MEASURE_ONLY.test(label))
    .map(([label, value]): [string, string] => [label, firstClause(value)])
    .filter(([, value]) => value.length >= 1 && value.length <= MAX_SHORT_VALUE);
  const rank = (label: string): number => {
    const i = ORDER.findIndex((k) => label.toLowerCase().includes(k));
    return i === -1 ? ORDER.length : i;
  };
  return clean
    .map((b, i) => ({ b, i }))
    .sort((a, c) => rank(a.b[0]) - rank(c.b[0]) || a.i - c.i)
    .map(({ b }) => b)
    .slice(0, MAX_SHORT_BULLETS);
}

export interface ProductMessageOptions {
  /** Add the product link (when the customer did not send it themselves) */
  withLink?: boolean;
  /** One or two sentences about what the product is, placed under the opening line */
  intro?: string;
}

/** Several products side by side (when the customer asks about "both"): each one's key details, then one question. */
export function compareProducts(products: ProductHit[], closing: string): string {
  const blocks = products.map((p) => {
    const lines = [`• *Price:* ${rupees(p.price)}`, `• *Stock:* ${p.inStock ? "In stock" : "Currently sold out"}`, ...shortDetails(p).map(([label, value]) => `• *${label}:* ${value}`)];
    return [`*${(squash(p.title).split(/\s[–—-]\s|\s\|\s|,/)[0] ?? p.title).slice(0, 90)}*`, lines.join("\n"), ...(p.url ? [`🔗 ${p.url}`] : [])].join("\n");
  });
  return [`Here are the details of ${products.length === 2 ? "both" : "all of them"}:`, ...blocks, closing].join("\n\n");
}

/** The finished WhatsApp message: a greeting, the product, a few key details and one question. Short on purpose. */
export function buildProductMessage(p: ProductHit, closing: string, options: ProductMessageOptions = {}): string {
  const title = squash(p.title).slice(0, 160);
  const details = shortDetails(p);
  const lines = [
    `• *Price:* ${rupees(p.price)}`,
    `• *Stock:* ${p.inStock ? "In stock" : "Currently sold out"}`,
    ...details.map(([label, value]) => `• *${label}:* ${value}`),
  ];
  // No "Hi" here: the customer was greeted once at the start, and a greeting on every reply sounds like talking to a stranger.
  const blocks = [`Here are the details for *${title}*`, ...(options.intro ? [options.intro] : []), "✨ *Product Details*", lines.join("\n")];
  if (options.withLink && p.url) blocks.push(`🔗 ${p.url}`);
  blocks.push(closing);
  return blocks.join("\n\n");
}

// ---------------------------------------------------------------------------------------------
// Tidying the model's own answer
// ---------------------------------------------------------------------------------------------

const MEASURE_LABEL = /^(?:height|width|depth|length|weight|size|diameter|thickness|dimensions?|capacity|volume|breadth)$/i;
const MEASUREMENT = /^[\d.,]+(?:\s*[-–×x]\s*[\d.,]+)*\s*(?:cm|mm|m|inches|inch|in|kg|g|gm|grams?|lb|oz|ft|ml|l)?\b/i;
const OPENER = /^(?:sure|certainly|of course|absolutely|happy to help|great choice)[!.]?\s*(?:\p{Extended_Pictographic}️?\s*)*/iu;
const TRAILING_QUESTION = /([^.!?\n•]*\?(?:\s*\p{Extended_Pictographic}️?)*)\s*$/u;

/** One bullet's value: a measurement stops at its unit, anything else at the end of its sentence. */
function bulletValue(label: string, value: string): string {
  const v = squash(value);
  const measured = MEASURE_LABEL.test(label) ? v.match(MEASUREMENT)?.[0] : null;
  // A value cut at the end of its sentence, or where a new sentence starts without a full stop ("Brass This is in stock").
  const sentence = (v.split(/(?<=[.!?])\s/)[0] ?? v).split(/\s+(?=(?:This|It|They|These|Would|Do|Is|Are|Can|You|We|If)\s)/)[0] ?? v;
  const cut = measured ?? sentence;
  return cut.replace(/[.\s]+$/, "").slice(0, 100);
}

/**
 * The model's product answer, laid out properly whatever shape it came in (bullets run together in one paragraph,
 * price and stock mentioned in a sentence, the question glued to the last bullet): the opening on its own line, the
 * short description, then one bullet per line with price and stock first, then the closing question. Price and stock
 * always come from the store's data, never from the model's words.
 */
export function beautifyProductReply(raw: string, p: ProductHit, closingFallback: string): string {
  let text = raw.replace(/\r/g, "").trim();

  const asked = text.match(TRAILING_QUESTION);
  let closing = asked?.[1] ? squash(asked[1]) : "";
  if (asked?.index !== undefined) text = text.slice(0, asked.index).trim();
  // A last detail glued to the question ("Brand: The Brasstown Would you like...?"): the detail goes back in the list.
  const glued = closing.match(/^(.*?:[^?]*?)\s+((?:Would|Do|Does|Did|Is|Are|Can|Could|Shall|Should|May|Which|What|How|Want|Need|Kya)\b[^:]*\?.*)$/);
  let gluedDetail = "";
  if (glued?.[1] && glued[2]) {
    gluedDetail = glued[1];
    closing = glued[2];
  }

  const firstBullet = text.indexOf("•");
  const introRaw = firstBullet >= 0 ? text.slice(0, firstBullet) : text;
  const chunks = [...(firstBullet >= 0 ? text.slice(firstBullet).split("•").map((c) => c.trim()).filter(Boolean) : []), ...(gluedDetail ? [gluedDetail] : [])];

  const bullets: [string, string][] = [];
  for (const chunk of chunks) {
    const m = chunk.match(/^\*?([^*:\n]{2,40}?)\s*:\s*\*?\s*([\s\S]*)$/);
    if (!m?.[1] || !m[2]) continue;
    const label = squash(m[1]);
    // Price and stock come from the store's data; "Item" only repeats the name.
    if (/^(?:price|stock|availability|in stock|available|item|product|product name|name)$/i.test(label)) continue;
    const value = bulletValue(label, m[2]);
    if (value && !bullets.some(([l]) => l.toLowerCase() === label.toLowerCase())) bullets.push([label, value]);
  }

  // Whatever the model left out of the list is added from the store's own data, so no detail is ever missing.
  const have = new Set(bullets.map(([l]) => l.toLowerCase()));
  const hasDimensions = [...have].some((l) => /^dimensions?$/.test(l));
  for (const [label, value] of shortDetails(p)) {
    const id = label.toLowerCase();
    if (have.has(id) || (hasDimensions && /^(?:height|width|depth|length|breadth)$/.test(id)) || bullets.length >= MAX_SHORT_BULLETS) continue;
    bullets.push([label, value]);
    have.add(id);
  }

  const opener = introRaw.match(OPENER)?.[0].trim() ?? "";
  const intro = squash(introRaw.slice(opener ? introRaw.match(OPENER)![0].length : 0).replace(/\n{3,}/g, "\n\n")).replace(/ *\n */g, "\n");

  if (p.inStock && !/checkout/i.test(closing)) closing = closingFallback;
  if (!closing) closing = closingFallback;

  const list = [`• *Price:* ${rupees(p.price)}`, `• *Stock:* ${p.inStock ? "In stock" : "Currently sold out"}`, ...bullets.map(([label, value]) => `• *${label}:* ${value}`)];
  return [opener, intro, list.join("\n"), closing].filter(Boolean).join("\n\n");
}
