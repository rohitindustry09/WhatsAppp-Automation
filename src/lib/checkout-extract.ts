/**
 * Reading a customer's delivery details out of free text (name, email, street, landmark, city, state and pincode in
 * any order), in whatever wording they write them.
 *
 * Parts with a fixed shape (email, phone, pincode) are found by plain code. The rest (name, street, landmark, city,
 * state) is read by the AI model, and every word it returns must really be in the customer's message, so it can
 * rearrange and tidy what was written but never invent an address.
 */
import type { ChatModel } from "./ai-registry";
import { sanitizeUserText } from "./ai-guard";

export interface Details {
  name: string;
  email: string;
  /** A number the customer typed; empty means "use their WhatsApp number" */
  phone: string;
  /** House or flat number and street */
  address: string;
  /** Landmark or area */
  address2: string;
  city: string;
  state: string;
  pincode: string;
}

export const EMPTY_DETAILS: Details = { name: "", email: "", phone: "", address: "", address2: "", city: "", state: "", pincode: "" };

/** What a checkout cannot go ahead without (the phone comes from WhatsApp, the landmark is optional). */
export const REQUIRED: (keyof Details)[] = ["name", "email", "address", "city", "state", "pincode"];

export const FIELD_LABEL: Record<keyof Details, string> = {
  name: "full name",
  email: "email address",
  phone: "phone number",
  address: "house number and street",
  address2: "apartment, suite or landmark",
  city: "city",
  state: "state",
  pincode: "6-digit pincode",
};

/** Reads the free-text part of a message (name, address, landmark, city, state). Returns only what it found. */
export type Extractor = (text: string) => Promise<Partial<Details>>;

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE = /(?:\+?91[\s-]?)?\b([6-9]\d{4}[\s-]?\d{5})\b/;
const PINCODE = /\b([1-9]\d{5})\b/;

export interface FixedParts {
  email?: string;
  phone?: string;
  pincode?: string;
  /** The message without those parts: what is left for the model to read */
  rest: string;
}

/** The email, phone number and pincode in a message, found by their shape. */
export function pickFixedParts(text: string): FixedParts {
  let rest = text;
  const out: FixedParts = { rest };
  const email = rest.match(EMAIL)?.[0];
  if (email) {
    out.email = email.toLowerCase();
    rest = rest.replace(email, " ");
  }
  const phone = rest.match(PHONE);
  if (phone?.[1]) {
    out.phone = `91${phone[1].replace(/\D/g, "")}`;
    rest = rest.replace(phone[0], " ");
  }
  const pin = rest.match(PINCODE)?.[1];
  if (pin) {
    out.pincode = pin;
    rest = rest.replace(pin, " ");
  }
  out.rest = rest.replace(/\b(?:email|e-mail|mail|phone|mobile|contact|pin\s*code|pincode|pin)\b\s*[:\-]?/gi, " ").replace(/\s+/g, " ").replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, "").trim();
  return out;
}

const SYSTEM = [
  "You read a customer's delivery details, written in a chat message in English, Hindi or Hinglish, and copy them into fields.",
  "Reply with ONLY a JSON object with the keys: name, address, address2, city, state.",
  "name: the person's name, only if they wrote it.",
  "address: the house or flat number and the street, colony or building.",
  "address2: the apartment, suite or floor and/or a landmark or area (for example \"Apt 4B, near the metro station\"), only if written.",
  "city: the city or town.",
  "state: the full Indian state or union territory name (for example Delhi, Maharashtra). You may work it out from the city.",
  "Use an empty string for anything that is not in the message. Copy the customer's own words. Never invent a name, number, street or landmark.",
].join("\n");

const FIELDS = ["name", "address", "address2", "city", "state"] as const;
const MAX_FIELD = 120;

const tokens = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];

/** Is a value the model returned really made of the customer's own words? (The state may be worked out from the city.) */
function inMessage(value: string, source: string): boolean {
  const have = new Set(tokens(source));
  const words = tokens(value);
  return words.length > 0 && words.filter((w) => have.has(w)).length / words.length >= 0.6;
}

/** Parses the model's JSON answer, keeping only fields that are plain text taken from the message. */
export function parseExtraction(raw: string, source: string): Partial<Details> {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return {};
  let json: unknown;
  try {
    json = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return {};
  }
  if (!json || typeof json !== "object") return {};
  const out: Partial<Details> = {};
  for (const key of FIELDS) {
    const value = (json as Record<string, unknown>)[key];
    if (typeof value !== "string") continue;
    const text = sanitizeUserText(value, MAX_FIELD).replace(/^[\s,;.-]+|[\s,;.-]+$/g, "");
    if (!text) continue;
    if (key === "name" && !/^[\p{L}\p{M}'. -]{2,60}$/u.test(text)) continue;
    if (key !== "state" && !inMessage(text, source)) continue;
    if (key === "state" && !/^[\p{L}\p{M}&' .-]{2,40}$/u.test(text)) continue;
    out[key] = text;
  }
  return out;
}

/** The model reading the free text. Any problem (no model, bad JSON, too slow) simply finds nothing. */
export async function extractWithModel(model: ChatModel, text: string): Promise<Partial<Details>> {
  const source = sanitizeUserText(text, 600);
  if (tokens(source).length < 2) return {};
  const raw = await model.complete({ system: SYSTEM, user: `Message: """${source}"""`, maxTokens: 160 });
  return parseExtraction(raw, source);
}

const titleCase = (text: string): string => text.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_m, pre: string, ch: string) => `${pre}${ch.toUpperCase()}`);

/** A short reply that answers the one question just asked ("Pune" when only the city is missing). */
export function fillSingle(field: keyof Details, text: string): Partial<Details> {
  const t = sanitizeUserText(text, MAX_FIELD).replace(/^[\s,;.-]+|[\s,;.-]+$/g, "");
  if (!t) return {};
  const words = t.split(/\s+/);
  if ((field === "name" || field === "city" || field === "state") && words.length <= 4 && /^[\p{L}\p{M}'. -]+$/u.test(t)) return { [field]: field === "name" ? t : titleCase(t) };
  if ((field === "address" || field === "address2") && t.length >= 4) return { [field]: t };
  return {};
}

/**
 * Everything a message tells about the delivery: the fixed parts by their shape, the rest read by the model. When
 * exactly one thing is missing and the reply is short, it is taken as that thing.
 */
export async function gatherDetails(text: string, extract: Extractor, missing: (keyof Details)[]): Promise<Partial<Details>> {
  const fixed = pickFixedParts(text);
  const found: Partial<Details> = {};
  if (fixed.email) found.email = fixed.email;
  if (fixed.phone) found.phone = fixed.phone;
  if (fixed.pincode) found.pincode = fixed.pincode;

  const freeTextFields = missing.filter((f) => FIELDS.includes(f as (typeof FIELDS)[number]));
  if (fixed.rest.length >= 3) {
    if (freeTextFields.length === 1 && fixed.rest.split(/\s+/).length <= 4) {
      Object.assign(found, fillSingle(freeTextFields[0] as keyof Details, fixed.rest));
    } else {
      let read: Partial<Details> = {};
      try {
        read = await extract(fixed.rest);
      } catch {
        read = {};
      }
      Object.assign(found, read);
      // A model that found nothing for the one thing still missing: take the short reply as it is.
      if (freeTextFields.length === 1 && !found[freeTextFields[0] as keyof Details]) Object.assign(found, fillSingle(freeTextFields[0] as keyof Details, fixed.rest));
    }
  }
  return found;
}

export const missingFields = (d: Details): (keyof Details)[] => REQUIRED.filter((f) => !d[f]);

/** "name, email and pincode" */
export function listFields(fields: (keyof Details)[]): string {
  const names = fields.map((f) => FIELD_LABEL[f]);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
