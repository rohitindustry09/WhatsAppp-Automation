/**
 * Helping a customer check out, in chat. The product, option and quantity are asked step by step by plain code; the
 * delivery details are read from whatever the customer writes (all in one message or piece by piece) by the AI model,
 * and only what is still missing is asked for. Then a link to the store's own secure checkout is sent with everything
 * already filled in.
 *
 * Nothing is created or charged here: the link is an ordinary Shopify cart link (no API permission needed), and the
 * customer reviews and pays on the store's checkout themselves. The details they type are kept only until the link is
 * sent, then wiped.
 */
import type { CheckoutDraft, Product } from "@prisma/client";
import { sanitizeUserText } from "./ai-guard";
import { EMPTY_DETAILS, gatherDetails, listFields, missingFields, type Details, type Extractor } from "./checkout-extract";
import { db } from "./db";
import { indianPrices } from "./store-topic";
import { isGreetingOnly } from "./welcome";

const DRAFT_TTL_MS = 6 * 3_600_000;
const MAX_QUANTITY = 20;
const MAX_VARIANTS_SHOWN = 8;
const MAX_ITEMS = 5;
/** Stock at or below this is mentioned to the customer when asking how many. */
const LOW_STOCK_NOTE = 10;
const COUNTRY = "India";

/** The question put to a customer who just read about an in-stock product. */
export const CHECKOUT_OFFER = "Would you like me to set up a checkout link for this product? 🛒";

const BUY_INTENT =
  /\b(?:(?:where|how)\s+(?:can|do|to)\s+(?:i\s+)?(?:buy|order|purchase)|(?:can|could|may|shall)\s+(?:i|we)\s+(?:please\s+)?(?:order|buy|purchase)\b|(?:order|buy|purchase)\s+(?:both|all|these|those|them|two|2)\b|(?:want|wanna|like|need)\s+(?:both|all|these|those|them|two|2)\b|(?:want|wanna|like|need)\s+to\s+(?:buy|order|purchase|get)|i(?:'?ll|\s+will)\s+(?:take|buy)|\bto\s+(?:order|buy|purchase)\s*[.!]*$|(?:buy|purchase)\s+(?:this|it|the|one|now|karna)|checkout|check\s*out|place\s+(?:an?\s+|the\s+|my\s+)?order|order\s+(?:this|it|karna|kar)|book\s+(?:this|it)|kharid\w*|lena\s*hai|lunga|lungi|chahiye|payment\s*link|checkout\s*link)\b/i;
/** Does the text say they want to buy? (exported so a "checkout link please" with no product can ask which one) */
export const wantsToBuyText = (text: string): boolean => BUY_INTENT.test(text) && !ASKING_ABOUT_AN_ORDER.test(text);

const ASKING_ABOUT_AN_ORDER = /\b(?:my\s+order|track\w*|status|where\s+is|delivered|cancel\w*\s+(?:my|the)\s+order)\b/i;
const YES = /^\s*(?:yes|yeah|yep|yup|y|sure|ok(?:ay)?|haan|han|ha|ji|please|go\s*ahead|definitely|of\s*course|confirm(?:ed)?)\b[\s\S]{0,24}$/i;
const NO = /^\s*(?:no|nope|nah|not\s*now|later|cancel|stop|never\s*mind|nevermind|nahi|na)\b[\s\S]{0,24}$/i;

const NUMBER_WORDS: Record<string, number> = { one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, paanch: 5, panch: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

export interface CheckoutContext {
  conversationId: string;
  /** The customer's WhatsApp number (digits), used to fill the phone field when it is a real number */
  phone: string;
  /** The store's customer-facing address, e.g. https://www.thebrasstown.com */
  storeUrl: string | null;
  /** Reads the free-text part of the customer's delivery details (the AI model) */
  extract: Extractor;
  /** The name on the customer's WhatsApp, filled in on the checkout page when known */
  name?: string | null;
  /** Asks the store how many of an option can be bought right now (null: could not be asked, the saved copy is used) */
  liveStock?: (variantId: string) => Promise<{ qty: number | null; inStock: boolean; price: string } | null>;
}

export interface CheckoutReply {
  text: string;
  /** The checkout cannot be set up by chat (no data for it): move the chat to the team */
  handoff?: boolean;
}

interface Variant {
  id: string;
  title: string;
  price: string;
  inStock: boolean;
  /** How many can be bought (null or missing: no limit known) */
  qty?: number | null;
}

function variantsOf(product: Product): Variant[] {
  try {
    const list = JSON.parse(product.variants) as Variant[];
    return Array.isArray(list) ? list.filter((v) => v && /^\d+$/.test(String(v.id))) : [];
  } catch {
    return [];
  }
}

/** " (only 2 available)" when the stock is small enough to be worth saying. */
const availability = (qty: number | null | undefined): string => (typeof qty === "number" && qty <= LOW_STOCK_NOTE ? ` (only ${qty} available)` : "");

const rupees = (value: number): string => indianPrices(`₹${Number.isInteger(value) ? value : value.toFixed(2)}`);
const optionName = (v: Variant): string => (v.title && v.title.toLowerCase() !== "default title" ? v.title : "");

/** The delivery details stored on a draft. */
const detailsOf = (d: CheckoutDraft): Details => ({ name: d.name, email: d.email, phone: d.phone, address: d.address, address2: d.address2, city: d.city, state: d.state, pincode: d.pincode });

/** The number to fill in: one the customer typed, else their WhatsApp number when it is a real one. */
const phoneFor = (draft: Pick<CheckoutDraft, "phone">, whatsapp: string): string => (draft.phone || (/^\d{8,15}$/.test(whatsapp) ? whatsapp : ""));

/** One product, option and quantity already set up for the checkout. */
interface Line {
  productId: string;
  variantId: string;
  quantity: number;
}

function parseList<T>(json: string): T[] {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

/** A product's own name in a chat: the part of its long store title before the first dash, bar or comma. */
const shortTitle = (title: string): string => {
  const name = (title.split(/\s[–—-]\s|\s\|\s|,/)[0] ?? title).trim() || title;
  return name.length > 80 ? `${name.slice(0, 80).trimEnd()}…` : name;
};

/** The items of a draft: the ones finished, or (an older draft) the single product it was on. */
function linesOf(d: CheckoutDraft): Line[] {
  const done = parseList<Line>(d.done).filter((l) => l && l.productId && l.variantId);
  if (done.length) return done;
  // An older draft that kept only its one product; a product still being asked about is not in the cart yet.
  const asking = d.step === "ASK_VARIANT" || d.step === "ASK_QTY";
  return !asking && d.productId && d.variantId ? [{ productId: d.productId, variantId: d.variantId, quantity: d.quantity }] : [];
}

/** Remembers which product the customer is looking at, so "yes" or "I'll take it" later knows what they mean. */
export async function rememberProduct(conversationId: string, productId: string, offered: boolean): Promise<void> {
  try {
    const draft = await db.checkoutDraft.findUnique({ where: { conversationId } });
    // Never disturb a checkout that is already under way.
    if (draft && draft.step !== "NONE" && draft.step !== "OFFERED" && Date.now() - draft.updatedAt.getTime() < DRAFT_TTL_MS) return;
    const data = { productId, variantId: null, step: offered ? "OFFERED" : "NONE", quantity: 1, done: "[]", queue: "[]", ...EMPTY_DETAILS };
    await db.checkoutDraft.upsert({ where: { conversationId }, update: data, create: { conversationId, ...data } });
  } catch {
    // remembering is a convenience: it must never stop an answer from being sent
  }
}

const clear = (conversationId: string) => db.checkoutDraft.deleteMany({ where: { conversationId } });

type Change = Partial<Details> & Partial<Pick<CheckoutDraft, "step" | "variantId" | "quantity" | "productId" | "done" | "queue">>;
const move = (draft: CheckoutDraft, data: Change) => db.checkoutDraft.update({ where: { id: draft.id }, data });
const save = (conversationId: string, data: Change) => db.checkoutDraft.upsert({ where: { conversationId }, update: data, create: { conversationId, ...data } });

/**
 * One customer message, in the context of a checkout: the reply to send, or null when the message has nothing to do
 * with a checkout (the assistant then answers it as usual). `resolveProducts` finds the products a message talks about
 * ("buy the brass diya set", a pasted product link, "both") when it is not about the one already discussed.
 */
export async function advanceCheckout(c: CheckoutContext, message: string, resolveProducts: () => Promise<{ id: string }[]>): Promise<CheckoutReply | null> {
  let draft = await db.checkoutDraft.findUnique({ where: { conversationId: c.conversationId } });
  if (draft && Date.now() - draft.updatedAt.getTime() > DRAFT_TTL_MS) {
    await clear(c.conversationId);
    draft = null;
  }
  const text = sanitizeUserText(message, 600);

  if (draft && ["ASK_VARIANT", "ASK_QTY", "ASK_DETAILS", "CONFIRM"].includes(draft.step)) return step(c, draft, text, resolveProducts);

  const wantsToBuy = (BUY_INTENT.test(text) || wantsAnother(text)) && !ASKING_ABOUT_AN_ORDER.test(text);

  if (draft?.step === "OFFERED") {
    if (YES.test(text) || wantsToBuy) {
      const named = wantsToBuy ? (await resolveProducts()).map((p) => p.id) : [];
      const ids = named.length ? named : draft.productId ? [draft.productId] : [];
      return ids.length ? begin(c, ids) : null;
    }
    if (NO.test(text)) {
      await clear(c.conversationId);
      return { text: "No problem at all! Let me know if there's anything else I can help you with. 😊" };
    }
    return null;
  }

  if (wantsToBuy) {
    const found = (await resolveProducts()).map((p) => p.id);
    const ids = found.length ? found : draft?.productId ? [draft.productId] : [];
    return ids.length ? begin(c, ids) : null;
  }
  return null;
}

/** Starts a checkout for one product or several: each one's option (if it has several) and quantity, then the details. */
async function begin(c: CheckoutContext, ids: string[]): Promise<CheckoutReply | null> {
  const unique = [...new Set(ids)].slice(0, MAX_ITEMS);
  if (!c.storeUrl) {
    await clear(c.conversationId);
    return { text: "I'd be glad to help you order this. Let me connect you with our team to complete it. 🙏", handoff: true };
  }
  const intro = unique.length > 1 ? [`Yes, you can order ${unique.length === 2 ? "both" : `all ${unique.length}`} in one checkout! 😊 I'll set them up one by one.`] : [];
  return startNext(c, unique, [], intro);
}

/** "2 × *Brass Lamp* and 1 × *Brass Bell*" */
async function describeLines(lines: Line[]): Promise<string> {
  const products = await db.product.findMany({ where: { id: { in: lines.map((l) => l.productId) } }, select: { id: true, title: true } });
  const title = (id: string) => shortTitle(products.find((p) => p.id === id)?.title ?? "your item");
  const parts = lines.map((l) => `${l.quantity} × *${title(l.productId)}*`);
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/**
 * Sets up the next product on the list: skips what cannot be bought, asks for an option when it has several, then for
 * a quantity. When the list is finished the delivery details are asked for.
 */
async function startNext(c: CheckoutContext, pending: string[], done: Line[], lead: string[]): Promise<CheckoutReply | null> {
  const rest = [...pending];
  const skipped: string[] = [];
  while (rest.length) {
    const id = rest.shift() as string;
    const product = await db.product.findUnique({ where: { id } });
    if (!product) continue;
    const title = shortTitle(product.title);
    const all = variantsOf(product);
    const buyable = all.filter((v) => v.inStock);
    if (all.length === 0) {
      await clear(c.conversationId);
      return { text: "I'd be glad to help you order this. Let me connect you with our team to complete it. 🙏", handoff: true };
    }
    if (!product.inStock || buyable.length === 0) {
      skipped.push(title);
      continue;
    }

    const note = skipped.length ? `${skipped.map((t) => `Sorry, *${t}* is currently sold out, so I've left it out.`).join(" ")}\n\n` : "";
    const opening = lead.length ? `${lead.join(" ")}\n\n${note}${done.length ? "Now" : "First,"} *${title}*` : done.length ? `${note}Now *${title}*` : `${note}Great choice! 😊 *${title}*`;
    const base = { productId: id, quantity: 1, done: JSON.stringify(done), queue: JSON.stringify(rest) };
    const named = buyable.filter((v) => optionName(v));
    if (buyable.length > 1 && named.length === buyable.length) {
      await save(c.conversationId, { ...base, ...(done.length ? {} : EMPTY_DETAILS), step: "ASK_VARIANT", variantId: null });
      const list = buyable.slice(0, MAX_VARIANTS_SHOWN).map((v, i) => `${i + 1}. ${optionName(v)} – ${rupees(Number(v.price))}`);
      return { text: `${opening} comes in these options:\n\n${list.join("\n")}\n\nWhich one would you like? Reply with the number.` };
    }
    const only = buyable[0] as Variant;
    await save(c.conversationId, { ...base, ...(done.length ? {} : EMPTY_DETAILS), step: "ASK_QTY", variantId: only.id });
    return { text: `${opening} is in stock${availability(only.qty)}. How many would you like?` };
  }

  // Nothing (more) to set up.
  if (done.length === 0) {
    const first = pending[0] ? await db.product.findUnique({ where: { id: pending[0] } }) : null;
    await save(c.conversationId, { productId: first?.id ?? null, step: "NONE", done: "[]", queue: "[]" });
    const names = skipped.map((t) => `*${t}*`).join(" and ");
    return { text: `Sorry, ${names || "that"} ${skipped.length > 1 ? "are" : "is"} currently sold out. 😔 I can help you find something similar, or say *notify me* and I'll message you when ${skipped.length > 1 ? "they're" : "it's"} back.` };
  }
  const note = skipped.length ? ` ${skipped.map((t) => `*${t}* is sold out, so I've left it out.`).join(" ")}` : "";
  return finishWithLink(c, done, note);
}

/**
 * Everything is chosen: the customer gets the store's own checkout link right away. Nothing else is asked here: they add
 * their delivery details on the store's secure checkout page, where they also pay. Only what is already known (the name on
 * their WhatsApp and their WhatsApp number) is filled in for them.
 */
async function finishWithLink(c: CheckoutContext, done: Line[], note: string): Promise<CheckoutReply> {
  if (!c.storeUrl || done.length === 0 || done.some((l) => !l.variantId)) {
    await clear(c.conversationId);
    return { text: "Let me connect you with our team to complete your order. 🙏", handoff: true };
  }
  // One last look at the store's stock before the link is made: nothing is sold on a number that went stale.
  if (c.liveStock) {
    const checks = await Promise.all(done.map(async (l) => ({ l, live: await c.liveStock?.(l.variantId) })));
    const short = checks.find((x) => x.live && (!x.live.inStock || (typeof x.live.qty === "number" && x.live.qty < x.l.quantity)));
    if (short?.live) {
      const product = await db.product.findUnique({ where: { id: short.l.productId } });
      const title = shortTitle(product?.title ?? "that item");
      const keep = done.filter((l) => l !== short.l);
      if (!short.live.inStock || short.live.qty === 0) {
        await save(c.conversationId, { step: "NONE", productId: keep[0]?.productId ?? null, done: "[]", queue: "[]" });
        return { text: `Sorry, *${title}* has just sold out, so I can't include it. 😔${keep.length ? " If you'd like the rest, tell me and I'll make the link without it." : " I can help you find something similar if you like."}` };
      }
      await save(c.conversationId, { step: "ASK_QTY", productId: short.l.productId, variantId: short.l.variantId, quantity: 1, done: JSON.stringify(keep), queue: "[]" });
      return { text: `Sorry, only ${short.live.qty} of *${title}* ${short.live.qty === 1 ? "is" : "are"} available right now. How many would you like? (up to ${short.live.qty})` };
    }
  }
  const phone = /^\d{8,15}$/.test(c.phone) ? c.phone : "";
  const link = checkoutLink(c.storeUrl, done.map((l) => ({ variantId: l.variantId, quantity: l.quantity })), { ...EMPTY_DETAILS, name: c.name?.trim() ?? "", phone });
  await save(c.conversationId, { step: "NONE", productId: done[done.length - 1]?.productId ?? null, variantId: null, done: "[]", queue: "[]", ...EMPTY_DETAILS });
  return { text: `Got it, ${await describeLines(done)}.${note}\n\nHere's your secure checkout link:\n\n🔗 ${link}\n\nOpen it to add your delivery address, review everything and complete your payment. If you'd like anything else added, just tell me. 😊` };
}

const quantityIn = (text: string): number | null => {
  const digits = text.match(/\b(\d{1,3})\b/);
  if (digits?.[1]) return Number(digits[1]);
  for (const [word, n] of Object.entries(NUMBER_WORDS)) if (new RegExp(`\\b${word}\\b`, "i").test(text)) return n;
  return null;
};

const DETAILS_REQUEST = [
  "To prepare your checkout, please share your delivery details. You can send everything in one message, in any order:",
  "",
  "• *Full name*",
  "• *Email address*",
  "• *House no. & street*",
  "• *Apartment / suite / landmark* (optional)",
  "• *City & state*",
  "• *Pincode*",
  "",
  "Format: Your Full Name, yourmail@gmail.com, House no. & street, apartment / suite / landmark (optional), city, state, pincode 📍",
].join("\n");

/** "add one more quantity for the lamp", "change the quantity to 3": the number of pieces of a product already set up. */
const CHANGE_QTY = /\b(?:one|two|three|four|five|\d+)\s+more\b|\banother\s+(?:one|piece|quantity)\b|\bmore\s+(?:quantity|qty|pieces?)\b|\b(?:change|update|increase|make)\b[^.]{0,40}\b(?:quantity|qty|pieces?)\b|\b(?:quantity|qty)\b[^.]{0,30}\b(?:to|=)\s*\d+/i;

/** "also want the brass bell", "i want this too": adding a product, not asking about it. */
const wantsAnother = (text: string): boolean => ADD_WORDS.test(text) && WANT_WORDS.test(text) && !/\b(?:know|details?|info|information|price|cost|about|tell|show|see|dimension|size|weight)\b/i.test(text);
/** "add another product", "can you add one more item": they want to put one more product in (and have not named it). */
const ADD_ANOTHER = /\b(?:add|want|order|buy|get|take|include)\b[^.?!]{0,30}\b(?:another|one\s+more|other|more)\b[^.?!]{0,20}\b(?:products?|items?|things?|ones?|idols?|pieces?)\b|\b(?:another|one\s+more|more)\s+(?:products?|items?|idols?|pieces?)\b/i;
const ADD_WORDS = /\b(?:also|too|as\s+well|add|plus|another|along\s+with)\b/i;
const WANT_WORDS = /\b(?:want|wanna|need|order|buy|get|take|chahiye)\b/i;
const CART_QUESTION = /\b(?:my|the)\s+(?:cart|basket)\b|\bcart\s+(?:products?|items?)\b|\bwhat\s+(?:have\s+i|did\s+i)\s+(?:added|selected|ordered|chosen)\b|\b(?:items?|products?)\s+(?:i\s+)?(?:added|selected|chose)\b|\border\s+so\s+far\b/i;

const namesOf = async (ids: string[]): Promise<string[]> => {
  const products = await db.product.findMany({ where: { id: { in: ids } }, select: { id: true, title: true } });
  return ids.map((id) => `*${shortTitle(products.find((p) => p.id === id)?.title ?? "your item")}*`);
};
const joinNames = (names: string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** What is in the checkout so far, and what is still needed. */
async function cartReply(draft: CheckoutDraft): Promise<CheckoutReply> {
  const lines = linesOf(draft);
  const inProgress = draft.step === "ASK_VARIANT" || draft.step === "ASK_QTY" ? (draft.productId ? [draft.productId] : []) : [];
  const waiting = [...inProgress, ...parseList<string>(draft.queue)];
  const products = await db.product.findMany({ where: { id: { in: [...lines.map((l) => l.productId), ...waiting] } }, select: { id: true, title: true } });
  const title = (id: string) => `*${shortTitle(products.find((p) => p.id === id)?.title ?? "your item")}*`;
  const items = [...lines.map((l) => `• ${l.quantity} × ${title(l.productId)}`), ...waiting.map((id) => `• ${title(id)} (quantity to be confirmed)`)];
  const next =
    draft.step === "ASK_VARIANT" ? "Which option would you like? Reply with the number."
    : draft.step === "ASK_QTY" ? `How many would you like of ${title(inProgress[0] ?? "")}? Just reply with a number.`
    : draft.step === "CONFIRM" ? "Shall I send your secure checkout link? Reply *YES*."
    : `I still need your ${listFields(missingFields(detailsOf(draft)))} to prepare the checkout.`;
  return { text: `${items.length ? `Here's your cart so far:\n\n${items.join("\n")}` : "Your cart is empty so far."}\n\n${next}` };
}

/** Adds products to a checkout that is under way: they are set up after the one being asked about, or right away. */
async function addItems(c: CheckoutContext, draft: CheckoutDraft, fresh: string[]): Promise<CheckoutReply | null> {
  const room = Math.max(0, MAX_ITEMS - linesOf(draft).length - parseList<string>(draft.queue).length - (draft.step === "ASK_VARIANT" || draft.step === "ASK_QTY" ? 1 : 0));
  const added = fresh.slice(0, room);
  if (added.length === 0) return { text: `I can put up to ${MAX_ITEMS} products in one checkout. Let's finish this one first, and I'll set up another right after. 😊` };
  const names = joinNames(await namesOf(added));
  if (draft.step === "ASK_VARIANT" || draft.step === "ASK_QTY") {
    await move(draft, { queue: JSON.stringify([...parseList<string>(draft.queue), ...added]) });
    const ask = draft.step === "ASK_QTY" ? "How many of the first one would you like? Just reply with a number." : "Which option would you like for the first one? Reply with the number.";
    return { text: `Sure, I'll add ${names} to your checkout too. 😊\n\n${ask}` };
  }
  // Delivery details or the summary: the new products are set up now, what is already done and typed stays.
  return startNext(c, added, linesOf(draft), [`Sure, I'll add ${names} too. 😊`]);
}

/** Changes how many of a product are in the checkout, when the customer asks, and carries on from where they were. */
async function changeQuantity(c: CheckoutContext, draft: CheckoutDraft, text: string, resolveProducts: () => Promise<{ id: string }[]>): Promise<CheckoutReply | null> {
  const lines = linesOf(draft);
  if (lines.length === 0) return null;
  const named = new Set((await resolveProducts()).map((p) => p.id));
  const targets = lines.filter((l) => named.has(l.productId));
  // "one more X" where X is not in the checkout yet is a new product, not a change of quantity.
  if (named.size > 0 && targets.length === 0) return null;
  const target = targets.length === 1 ? targets[0] : lines.length === 1 ? lines[0] : undefined;
  if (!target) {
    const products = await db.product.findMany({ where: { id: { in: lines.map((l) => l.productId) } }, select: { id: true, title: true } });
    const names = lines.map((l) => `*${shortTitle(products.find((p) => p.id === l.productId)?.title ?? "your item")}*`);
    return { text: `Of course! Which one should I change: ${names.join(" or ")}?` };
  }
  const n = quantityIn(text) ?? 1;
  const adding = /\bmore\b|\badd\b|\banother\b|\bincrease\b/i.test(text);
  const quantity = adding ? target.quantity + n : n;
  if (quantity < 1 || quantity > MAX_QUANTITY) return { text: `I can set up between 1 and ${MAX_QUANTITY} pieces here. How many would you like?` };
  const done = lines.map((l) => (l === target ? { ...l, quantity } : l));
  await move(draft, { done: JSON.stringify(done) });
  if (draft.step === "CONFIRM") return { text: `Updated! ✅\n\n${await summary(c, { ...draft, done: JSON.stringify(done) })}` };
  const have = detailsOf(draft);
  const lead = `Done! ✅ Now you have ${await describeLines(done)}.`;
  return { text: Object.values(have).every((v) => !v) ? `${lead}\n\n${DETAILS_REQUEST}` : `${lead} I still need your ${listFields(missingFields(have))}.` };
}

async function step(c: CheckoutContext, draft: CheckoutDraft, text: string, resolveProducts: () => Promise<{ id: string }[]>): Promise<CheckoutReply | null> {
  // A fresh "hi" is a new conversation, not an answer: the half-finished checkout is dropped.
  if (isGreetingOnly(text)) {
    await clear(c.conversationId);
    return null;
  }
  if (CART_QUESTION.test(text)) return cartReply(draft);
  // The customer names one more product they want ("also want the brass bell"), or says they want to add one: it is
  // added to the checkout, nothing already set up is lost.
  const addingAnother = ADD_ANOTHER.test(text);
  if ((BUY_INTENT.test(text) || wantsAnother(text) || addingAnother) && !ASKING_ABOUT_AN_ORDER.test(text) && !/^\s*\d{1,2}\s*$/.test(text)) {
    const ids = (await resolveProducts()).map((p) => p.id);
    const inProgress = draft.step === "ASK_VARIANT" || draft.step === "ASK_QTY" ? (draft.productId ? [draft.productId] : []) : [];
    const known = new Set([...linesOf(draft).map((l) => l.productId), ...inProgress, ...parseList<string>(draft.queue)]);
    const fresh = [...new Set(ids)].filter((id) => !known.has(id));
    if (fresh.length) return addItems(c, draft, fresh);
    if (addingAnother) return { text: "Of course! Which product would you like to add? Send me its name or link, or say *similar* and I'll show you some options. 😊" };
  }
  if ((draft.step === "ASK_DETAILS" || draft.step === "CONFIRM") && CHANGE_QTY.test(text)) {
    const changed = await changeQuantity(c, draft, text, resolveProducts);
    if (changed) return changed;
  }
  // A question in the middle of a checkout ("what is the delivery time?") is answered normally; the checkout waits.
  if (text.includes("?")) return null;
  if (NO.test(text)) {
    await clear(c.conversationId);
    return { text: "No problem, I've cancelled that. Let me know if you need anything else. 😊" };
  }

  if (draft.step === "ASK_VARIANT" || draft.step === "ASK_QTY") {
    const product = draft.productId ? await db.product.findUnique({ where: { id: draft.productId } }) : null;
    if (!product) {
      await clear(c.conversationId);
      return null;
    }
    const title = shortTitle(product.title);

    if (draft.step === "ASK_VARIANT") {
      const buyable = variantsOf(product).filter((v) => v.inStock).slice(0, MAX_VARIANTS_SHOWN);
      const n = Number(text.match(/\b(\d{1,2})\b/)?.[1]);
      const chosen = buyable[n - 1] ?? buyable.find((v) => optionName(v) && text.toLowerCase().includes(optionName(v).toLowerCase()));
      if (!chosen) return { text: `Please reply with the number of the option you'd like (1 to ${buyable.length}).` };
      await move(draft, { step: "ASK_QTY", variantId: chosen.id });
      return { text: `${optionName(chosen) || title}, noted${availability(chosen.qty)}. How many would you like?` };
    }

    const n = quantityIn(text);
    if (n === null) return { text: "How many would you like? Just reply with a number, for example 1." };
    if (n < 1 || n > MAX_QUANTITY) return { text: `I can set up between 1 and ${MAX_QUANTITY} pieces here. How many would you like?` };
    // Never more than the store really has: the real stock saved from the store decides, not a guess.
    const live = draft.variantId ? await c.liveStock?.(draft.variantId) : null;
    if (live && !live.inStock) {
      await clear(c.conversationId);
      return { text: `Sorry, *${title}* has just sold out. 😔 I can help you find something similar if you like.` };
    }
    const stock = live ? live.qty : variantsOf(product).find((v) => v.id === draft.variantId)?.qty;
    if (typeof stock === "number" && n > stock) {
      return { text: stock <= 1 ? `Sorry, we only have ${stock} of *${title}* available right now. Would you like to order ${stock}? Reply *1*, or tell me if you'd like something else. 😊` : `Sorry, we only have ${stock} of *${title}* available right now. I can set up up to ${stock} for you. How many would you like? 😊` };
    }
    const done = [...parseList<Line>(draft.done), { productId: product.id, variantId: draft.variantId ?? "", quantity: n }];
    const queue = parseList<string>(draft.queue);
    if (queue.length) return startNext(c, queue, done, [`Got it, ${n} × *${title}*.`]);
    return finishWithLink(c, done, "");
  }

  // ASK_DETAILS and CONFIRM both read details out of the message; the difference is what happens next.
  const confirming = draft.step === "CONFIRM";
  if (confirming && YES.test(text)) return sendLink(c, draft);

  const have = detailsOf(draft);
  const found = await gatherDetails(text, c.extract, missingFields(have));
  const merged: Details = { ...have, ...found };
  const changed = (Object.keys(found) as (keyof Details)[]).filter((k) => found[k] && found[k] !== have[k]);
  // Nothing in it is a delivery detail and it does not look like an attempt at one ("menu", "what do you mean"): the
  // assistant answers it, and the checkout waits where it was.
  if (changed.length === 0 && !/[\d@,]/.test(text) && text.trim().split(/\s+/).length < 7) return null;

  if (changed.length) await move(draft, { ...found });
  const missing = missingFields(merged);

  if (missing.length) {
    if (confirming) await move(draft, { step: "ASK_DETAILS" });
    const first = merged.name.split(" ")[0];
    const noted = changed.filter((k) => k !== "phone");
    const thanks = noted.length ? `Thank you${first ? `, ${first}` : ""}! I've noted your ${listFields(noted)}.` : "Sorry, I couldn't pick those details out of that.";
    return { text: `${thanks} I still need your ${listFields(missing)}.` };
  }

  await move(draft, { step: "CONFIRM" });
  const summaryText = await summary(c, { ...draft, ...merged });
  return { text: confirming && changed.length ? `Updated! ✅\n\n${summaryText}` : summaryText };
}

/** Each item with its option, price and quantity, from the products and options saved at the store. */
async function itemsOf(draft: CheckoutDraft): Promise<{ line: Line; product: Product; variant: Variant | undefined }[]> {
  const lines = linesOf(draft);
  const products = await db.product.findMany({ where: { id: { in: lines.map((l) => l.productId) } } });
  return lines.flatMap((line) => {
    const product = products.find((p) => p.id === line.productId);
    return product ? [{ line, product, variant: variantsOf(product).find((v) => v.id === line.variantId) }] : [];
  });
}

async function summary(c: CheckoutContext, draft: CheckoutDraft): Promise<string> {
  const items = await itemsOf(draft);
  const price = (i: (typeof items)[number]) => Number(i.variant?.price ?? i.product.price) * i.line.quantity;
  const total = items.reduce((sum, i) => sum + price(i), 0);
  const option = (i: (typeof items)[number]) => (i.variant && optionName(i.variant) ? ` (${optionName(i.variant)})` : "");
  const phone = phoneFor(draft, c.phone);
  const address = [draft.address, draft.address2, draft.city, `${draft.state} ${draft.pincode}`.trim()].filter(Boolean).join(", ");
  const only = items.length === 1 ? items[0] : undefined;
  return [
    "Here's your order summary:",
    "",
    ...(only
      ? [`• *Item:* ${shortTitle(only.product.title)}${option(only)}`, `• *Quantity:* ${only.line.quantity}`]
      : ["• *Items:*", ...items.map((i) => `   – ${shortTitle(i.product.title)}${option(i)} × ${i.line.quantity}: ${rupees(price(i))}`)]),
    `• *Total:* ${rupees(total)} (any shipping charge is shown at checkout)`,
    `• *Name:* ${draft.name}`,
    `• *Email:* ${draft.email}`,
    ...(phone ? [`• *Phone:* +${phone}`] : []),
    `• *Deliver to:* ${address}`,
    "",
    "Shall I send your secure checkout link? Reply *YES*, or tell me what to change (for example \"change my email to …\").",
  ].join("\n");
}

/** The store's own cart link for these products and quantities, with the customer's details filled in. */
export function checkoutLink(storeUrl: string, items: { variantId: string; quantity: number }[], d: Details): string {
  const [first = "", ...rest] = d.name.split(" ");
  const params = new URLSearchParams();
  const set = (key: string, value: string) => value && params.set(key, value);
  set("checkout[email]", d.email);
  set("checkout[shipping_address][first_name]", first);
  set("checkout[shipping_address][last_name]", rest.join(" "));
  set("checkout[shipping_address][address1]", d.address);
  set("checkout[shipping_address][address2]", d.address2);
  set("checkout[shipping_address][city]", d.city);
  set("checkout[shipping_address][province]", d.state);
  set("checkout[shipping_address][zip]", d.pincode);
  params.set("checkout[shipping_address][country]", COUNTRY);
  if (/^\d{8,15}$/.test(d.phone)) params.set("checkout[shipping_address][phone]", `+${d.phone}`);
  const cart = items.map((i) => `${i.variantId}:${i.quantity}`).join(",");
  return `${storeUrl.replace(/\/+$/, "")}/cart/${cart}?${params.toString()}`;
}

async function sendLink(c: CheckoutContext, draft: CheckoutDraft): Promise<CheckoutReply> {
  const items = await itemsOf(draft);
  if (items.length === 0 || items.some((i) => !i.variant) || !c.storeUrl) {
    await clear(c.conversationId);
    return { text: "Let me connect you with our team to complete your order. 🙏", handoff: true };
  }
  const details = { ...detailsOf(draft), phone: phoneFor(draft, c.phone) };
  const link = checkoutLink(c.storeUrl, items.map((i) => ({ variantId: i.line.variantId, quantity: i.line.quantity })), details);
  // The typed details are wiped now that they are in the link; the last product stays so "one more" still works.
  await db.checkoutDraft.update({ where: { id: draft.id }, data: { step: "NONE", variantId: null, done: "[]", queue: "[]", ...EMPTY_DETAILS } });
  return { text: `Here's your secure checkout link:\n\n🔗 ${link}\n\nYou can review everything and complete your payment there. If you need any help, just message me. 😊` };
}
