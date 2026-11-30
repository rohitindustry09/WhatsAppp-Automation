/**
 * Turns a product's Shopify metafields (the dimensions, material, care instructions and other details shown on the
 * product page) into clean "Label: value" lines a customer can read. Unreadable ones (references to other objects,
 * JSON blobs, SEO and review-app data) are left out.
 */

export interface MetafieldNode {
  namespace: string;
  key: string;
  type: string;
  value: string | null;
  definition?: { name?: string | null } | null;
}

const MAX_VALUE_CHARS = 300;
const MAX_LINES = 20;
const MAX_SPECS_CHARS = 1500;

/** Namespaces owned by apps for their own purposes (reviews, SEO, feeds, search), not product information. */
const SKIP_NAMESPACE = /^(?:shopify--|global$|reviews|judgeme|yotpo|stamped|loox|okendo|mm-google|google|facebook|inventory|seo|bold|klaviyo|lai|spr|ali|app--|instant|nosto|omnisend|trustpilot|fera)/i;

/** Labels of back-office data that is not product information (feeds, SKUs, ids, taxes, supplier data). */
export const SKIP_LABEL = /(?:google|facebook|category|\bsku\b|barcode|gtin|\bmpn\b|\bupc\b|\bean\b|supplier|vendor code|\bcost\b|margin|\bhsn\b|\btax\b|internal|\bfeed\b|shipping profile|sort order|\bid\b|\bsync\b|metafield|badge|schema|\bseo\b)/i;

const UNITS: Record<string, string> = {
  INCHES: "inches",
  FEET: "ft",
  YARDS: "yd",
  MILLIMETERS: "mm",
  CENTIMETERS: "cm",
  METERS: "m",
  KILOGRAMS: "kg",
  GRAMS: "g",
  POUNDS: "lb",
  OUNCES: "oz",
  MILLILITERS: "ml",
  CENTILITERS: "cl",
  LITERS: "L",
  FLUID_OUNCES: "fl oz",
};

const humanize = (key: string): string => {
  const words = key.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
};

const isReference = (value: string): boolean => /^gid:\/\//.test(value.trim());

function measurement(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const { value, unit } = raw as { value?: unknown; unit?: unknown };
  if (typeof value !== "number" && typeof value !== "string") return null;
  const name = typeof unit === "string" ? (UNITS[unit] ?? unit.toLowerCase().replace(/_/g, " ")) : "";
  return `${value}${name ? ` ${name}` : ""}`;
}

/** Shopify's rich text is a JSON tree: its words, paragraph by paragraph. */
function richText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const n = node as { type?: string; value?: string; children?: unknown[] };
  if (typeof n.value === "string") return n.value;
  const parts = (n.children ?? []).map(richText);
  return n.type === "root" || n.type === "list" ? parts.join("\n") : n.type === "list-item" ? `• ${parts.join("")}` : parts.join("");
}

const stripTags = (text: string): string => text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** The readable value of one metafield, or null when it is not something to show a customer. */
export function metafieldValue(m: MetafieldNode): string | null {
  const raw = (m.value ?? "").trim();
  if (!raw || isReference(raw)) return null;
  const type = m.type.toLowerCase();

  let text: string | null = null;
  if (type === "dimension" || type === "weight" || type === "volume") text = measurement(parseJson(raw));
  else if (type === "rich_text_field") text = richText(parseJson(raw)).trim() || null;
  else if (type === "boolean") text = raw === "true" ? "Yes" : raw === "false" ? "No" : null;
  else if (type.startsWith("list.")) {
    const items = parseJson(raw);
    if (!Array.isArray(items)) return null;
    const shown = items.map((i) => (typeof i === "string" ? i : measurement(i))).filter((i): i is string => Boolean(i) && !isReference(String(i)));
    text = shown.length ? shown.join(", ") : null;
  } else if (/reference|^json|^money|^rating|^color$|^file/.test(type) || type === "json") text = null;
  else text = raw.includes("<") ? stripTags(raw) : raw;

  if (!text) return null;
  return text.replace(/[ \t]+/g, " ").trim().slice(0, MAX_VALUE_CHARS) || null;
}

/** "Material: Brass" lines for every readable metafield, label first, in the order Shopify returned them. */
export function formatSpecs(nodes: MetafieldNode[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const m of nodes) {
    if (SKIP_NAMESPACE.test(m.namespace)) continue;
    const value = metafieldValue(m);
    if (!value) continue;
    const label = (m.definition?.name?.trim() || humanize(m.key)).slice(0, 60);
    if (SKIP_LABEL.test(label) || SKIP_LABEL.test(m.key.replace(/_/g, " "))) continue;
    const id = label.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    lines.push(`${label}: ${value.replace(/\n+/g, "; ")}`);
    if (lines.length >= MAX_LINES) break;
  }
  return lines.join("\n").slice(0, MAX_SPECS_CHARS);
}
