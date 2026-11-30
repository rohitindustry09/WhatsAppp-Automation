/**
 * What a customer's wording asks of a product search besides the product itself: a budget ("under 1000", "within 2k"),
 * a sort ("cheapest", "most expensive") and a size ("5 inch"). Read by plain code so numbers are never left to the
 * model: it only ever sees products that already fit, sorted the way the customer asked.
 */
import type { ProductHit } from "./assistant";

export interface SearchIntent {
  maxPrice?: number;
  minPrice?: number;
  sort?: "asc" | "desc";
  sizeInches?: number;
}

const AMOUNT = String.raw`(?:rs\.?|₹|inr)?\s*([\d,]+(?:\.\d+)?)\s*(k|thousand|lakh|lac)?`;

function toNumber(raw: string, unit: string | undefined): number {
  const n = Number(raw.replace(/,/g, ""));
  const u = (unit ?? "").toLowerCase();
  return u === "k" || u === "thousand" ? n * 1000 : u === "lakh" || u === "lac" ? n * 100000 : n;
}

export function parseIntent(message: string): SearchIntent {
  const text = message.toLowerCase();
  const out: SearchIntent = {};

  const between = text.match(new RegExp(String.raw`(?:between|from)\s*${AMOUNT}\s*(?:and|to|-)\s*${AMOUNT}`, "i"));
  if (between?.[1] && between[3]) {
    out.minPrice = toNumber(between[1], between[2]);
    out.maxPrice = toNumber(between[3], between[4]);
  } else {
    const max = text.match(new RegExp(String.raw`(?:under|below|less\s+than|within|upto|up\s+to|not\s+more\s+than|max(?:imum)?|budget(?:\s+of|\s+is)?|<)\s*${AMOUNT}`, "i")) ?? text.match(new RegExp(String.raw`${AMOUNT}\s*(?:ke\s+andar|tak|se\s+kam|or\s+less|and\s+below)`, "i"));
    if (max?.[1]) out.maxPrice = toNumber(max[1], max[2]);
    const min = text.match(new RegExp(String.raw`(?:above|over|more\s+than|at\s*least|minimum|starting\s+(?:from|at)|>)\s*${AMOUNT}`, "i"));
    if (min?.[1]) out.minPrice = toNumber(min[1], min[2]);
  }

  if (/\b(?:cheapest|cheap|lowest\s+price|least\s+expensive|low\s+budget|sasta|sabse\s+sasta|affordable)\b/.test(text)) out.sort = "asc";
  else if (/\b(?:most\s+expensive|costliest|highest\s+price|premium|luxury|mehenga|sabse\s+mehenga)\b/.test(text)) out.sort = "desc";

  const size = text.match(/(\d+(?:\.\d+)?)\s*(?:inch(?:es)?|in\b|")/);
  if (size?.[1]) out.sizeInches = Number(size[1]);
  return out;
}

export const hasIntent = (i: SearchIntent): boolean => i.maxPrice !== undefined || i.minPrice !== undefined || i.sort !== undefined || i.sizeInches !== undefined;

const priceOf = (p: ProductHit): number => Number(p.price) || 0;
const inchesRe = (n: number): RegExp => new RegExp(String.raw`(?<![\d.])${String(n).replace(".", String.raw`\.`)}(?:\.0)?[\s-]*(?:inch|inches|in\b|")`, "i");

export interface Applied {
  hits: ProductHit[];
  /** Plain statements for the model when the request could not be met exactly */
  notes: string[];
}

/** The products that fit the budget and size, sorted as asked; a note says so when nothing fits exactly. */
export function applyIntent(hits: ProductHit[], intent: SearchIntent): Applied {
  const notes: string[] = [];
  let list = [...hits];

  if (intent.sizeInches !== undefined) {
    const re = inchesRe(intent.sizeInches);
    const sized = list.filter((p) => re.test(p.title));
    if (sized.length) list = sized;
    else notes.push(`NOTE: no product in the requested size (${intent.sizeInches} inches) was found; these are other sizes. Say so.`);
  }
  if (intent.minPrice !== undefined) list = list.filter((p) => priceOf(p) >= (intent.minPrice ?? 0));
  if (intent.maxPrice !== undefined) {
    const within = list.filter((p) => priceOf(p) <= (intent.maxPrice ?? Infinity));
    if (within.length === 0 && list.length) {
      const lowest = [...list].sort((a, b) => priceOf(a) - priceOf(b))[0];
      notes.push(`NOTE: nothing was found at or under ₹${intent.maxPrice}${lowest ? `. The lowest price for this search is ₹${priceOf(lowest)}` : ""}. Say so.`);
      list = [];
    } else list = within;
  }

  const direction = intent.sort ?? (intent.maxPrice !== undefined || intent.minPrice !== undefined ? "asc" : undefined);
  if (direction) {
    // In-stock products first, then by price.
    list.sort((a, b) => Number(b.inStock) - Number(a.inStock) || (direction === "asc" ? priceOf(a) - priceOf(b) : priceOf(b) - priceOf(a)));
  }
  return { hits: list, notes };
}
