import type { Contact, Prisma } from "@prisma/client";
import { getActiveStore } from "./active-store";
import type { AssistantTools, CollectionHit, OrderView, ProductHit } from "./assistant";
import { db } from "./db";
import { findLearned } from "./learning";
import { getStoreUrl } from "./store-url";
import { lookupContactId } from "./test-contact";
import { formatAddress, type Address, type OrderItem } from "./template";

const MAX_PRODUCTS = 8;
const MAX_ORDERS = 5;

const stripTitle = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, "");

/** Filler in English and Hinglish: what is left after dropping it is the product the customer means. */
const GENERIC_WORDS = new Set(
  (
    "do you have has any the an of for me my want need show tell about is are there with in on to and or your can get give please pls plz hi hii hello hey ok okay yes no thanks thank " +
    "details detail info information price cost much how what which when where product products item items it this that these those one some collection collections category categories range catalogue catalog " +
    "more most very really just only also still even much many some any all each every other another similar simmilar alternative alternatives link links anything everything something stuff thing things under below above over cheap cheapest costliest affordable premium budget rupees rs inr buy purchase order checkout want wanna wish take book kharidna kharid lena lunga lungi place kitne kitna ka ki ke hai hain kya mujhe chahiye aap aapke mera meri hum ye yeh woh"
  ).split(" "),
);

/** Words about the store's rules, not about a product: "is cod available?" is not a search for a product called "cod". */
const POLICY_WORDS = new Set("cod available availability delivery deliver shipping ship return returns refund exchange payment pay days day time long many warranty discount offer offers coupon gst invoice".split(" "));
const SEARCH_STOPWORDS = new Set([...GENERIC_WORDS, ...POLICY_WORDS]);

/** Words worth searching for: "do you have a brass ganesha idol?" gives brass, ganesha and idol. */
export const searchWords = (query: string): string[] =>
  [...new Set(query.split(/\s+/).map(stripTitle).filter((w) => w.length >= 3 && !SEARCH_STOPWORDS.has(w)))].slice(0, 6);

/** What the customer is told about an order's progress, in plain words. */
function shippingStatus(o: { fulfillment: string; codStatus: string }): string {
  if (o.codStatus === "CANCELLED") return "Cancelled";
  const f = o.fulfillment.toLowerCase();
  if (f === "fulfilled") return "Shipped";
  if (f === "partial") return "Partly shipped";
  return "Being prepared";
}

function toOrderView(o: {
  orderNumber: string;
  createdAt: Date;
  itemsJson: string;
  total: string;
  currency: string;
  isCOD: boolean;
  codStatus: string;
  fulfillment: string;
  addressJson: string;
  trackingNo: string | null;
  trackingUrl: string | null;
}): OrderView {
  return {
    orderNumber: o.orderNumber,
    placedOn: o.createdAt.toISOString().slice(0, 10),
    items: (JSON.parse(o.itemsJson) as OrderItem[]).map((i) => ({ title: i.title, qty: i.qty, price: i.price })),
    total: o.total,
    currency: o.currency,
    payment: o.isCOD ? "Cash on Delivery" : "Prepaid",
    codStatus: o.isCOD ? o.codStatus.toLowerCase() : "n/a",
    shipping: shippingStatus(o),
    shipsTo: formatAddress(JSON.parse(o.addressJson) as Address),
    trackingNo: o.trackingNo,
    trackingUrl: o.trackingUrl,
  };
}

/**
 * The assistant's tools. All of them only READ, and every order lookup is fixed to the customer who is chatting:
 * the model never chooses whose orders to see, and a phone number is never part of what it gets back.
 */
export function buildTools(contact: Contact): AssistantTools {
  const customerId = lookupContactId(contact);

  type Row = { id: string; title: string; handle: string; price: string; inStock: boolean; productType: string; vendor: string; collections: string; description: string; specs: string };
  /** "idols" finds "Idol", "diyas" finds "Diya". */
  const singular = (w: string): string => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
  const toHit = (p: Row, base: string | null): ProductHit => ({
    id: p.id,
    title: p.title,
    price: p.price,
    inStock: p.inStock,
    url: base ? `${base}/products/${p.handle}` : null,
    type: p.productType || undefined,
    vendor: p.vendor || undefined,
    collections: p.collections ? p.collections.split("|").filter(Boolean) : undefined,
    description: p.description || undefined,
    specs: p.specs || undefined,
  });
  const order = [{ inStock: "desc" as const }, { updatedAt: "desc" as const }];

  async function searchProducts(query: string, opts: { limit?: number; allowEmptyQuery?: boolean; strict?: boolean } = {}): Promise<ProductHit[]> {
    const store = await getActiveStore();
    if (!store) return [];
    const words = searchWords(query);
    const limit = opts.limit ?? MAX_PRODUCTS;
    if (words.length === 0) {
      // A request that is only a budget or a sort ("anything under 1000", "the cheapest") looks through everything.
      if (!opts.allowEmptyQuery) return [];
      const all = await db.product.findMany({ where: { storeId: store.id }, orderBy: order, take: limit });
      const home = await getStoreUrl();
      return all.map((p) => toHit(p, home));
    }
    const base = await getStoreUrl();
    // A word may be in the name, the kind of product, a tag, a collection or the brand.
    const hasWord = (raw: string) => {
      const w = singular(raw);
      return { OR: [{ title: { contains: w } }, { productType: { contains: w } }, { tags: { contains: w } }, { collections: { contains: w } }, { vendor: { contains: w } }] };
    };
    const where = (mode: "AND" | "OR") => ({ storeId: store.id, [mode]: words.map(hasWord) });
    // A message that is not about the store by its wording is searched strictly: whole words only, every one of them
    // ("write me a poem" must not find an ink pot, "times" must not find a "timer").
    if (opts.strict) {
      const candidates = await db.product.findMany({ where: { storeId: store.id, AND: words.map(hasWord) }, orderBy: order, take: 200 });
      const tokens = (p: (typeof candidates)[number]) => new Set(`${p.title} ${p.productType} ${p.tags} ${p.collections} ${p.vendor}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
      const whole = (w: string, p: (typeof candidates)[number]) => {
        const have = tokens(p);
        const one = singular(w);
        return have.has(w) || have.has(one) || have.has(`${one}s`) || have.has(`${one}es`);
      };
      return candidates.filter((p) => words.every((w) => whole(w, p))).slice(0, limit).map((p) => toHit(p, base));
    }

    // Every word first (precise); if nothing matches, any word (a looser, still ranked-by-recency match).
    let rows = await db.product.findMany({ where: where("AND"), orderBy: order, take: limit });
    if (rows.length === 0 && words.length > 2) {
      // Looser: most of the words (not just any one: "capital of france" must not find a product for "capital").
      const candidates = await db.product.findMany({ where: where("OR"), orderBy: order, take: 60 });
      const need = Math.max(2, Math.ceil(words.length * 0.6));
      const text = (p: (typeof candidates)[number]) => `${p.title} ${p.productType} ${p.tags} ${p.collections} ${p.vendor}`.toLowerCase();
      rows = candidates.filter((p) => words.filter((w) => text(p).includes(singular(w))).length >= need).slice(0, limit);
    }
    // Typos ("ganeshaa", "diyaa"): match on the first letters of each word.
    if (rows.length === 0) {
      const prefixes = words.filter((w) => w.length >= 5).map((w) => w.slice(0, 4));
      if (prefixes.length) rows = await db.product.findMany({ where: { storeId: store.id, OR: prefixes.map((w) => ({ title: { contains: w } })) }, orderBy: order, take: limit });
    }
    return rows.map((p) => toHit(p, base));
  }

  async function productByHandle(handle: string): Promise<ProductHit | null> {
    const store = await getActiveStore();
    if (!store) return null;
    const row = await db.product.findFirst({ where: { storeId: store.id, handle: handle.toLowerCase() } });
    return row ? toHit(row, await getStoreUrl()) : null;
  }

  async function productById(id: string): Promise<ProductHit | null> {
    const row = await db.product.findUnique({ where: { id } });
    return row ? toHit(row, await getStoreUrl()) : null;
  }

  async function searchCollections(query: string): Promise<CollectionHit[]> {
    const store = await getActiveStore();
    if (!store) return [];
    const words = searchWords(query);
    if (words.length === 0) return [];
    const base = await getStoreUrl();
    // Every word must be in the collection's name ("brass idols" finds "Brass Idols"; "idol" alone finds both "Idols" collections).
    const found = await db.collection.findMany({ where: { storeId: store.id, AND: words.map((w) => ({ title: { contains: singular(w) } })) }, take: 2 });
    return Promise.all(
      found.map(async (c) => {
        const rows = await db.product.findMany({ where: { storeId: store.id, collections: { contains: `|${c.title}|` } }, orderBy: order, take: 4 });
        return { title: c.title, url: base ? `${base}/collections/${c.handle}` : null, products: rows.map((p) => toHit(p, base)) };
      }),
    );
  }

  // An order is this customer's only when it is linked to them, or the number on the order is the number they are
  // writing from (the last ten digits match). Nothing else is ever shown, whatever order number is asked for.
  const ownOrders = (): Prisma.OrderWhereInput => {
    const tail = contact.phone.replace(/\D/g, "").slice(-10);
    return { OR: [{ contactId: customerId }, ...(tail.length === 10 ? [{ customerPhone: { endsWith: tail } }] : [])] };
  };

  const myOrders = async (): Promise<OrderView[]> =>
    (await db.order.findMany({ where: ownOrders(), orderBy: [{ orderedAt: "desc" }, { createdAt: "desc" }], take: MAX_ORDERS })).map(toOrderView);

  async function findOrder(orderNumber: string): Promise<OrderView | null> {
    const digits = orderNumber.replace(/\D/g, "");
    if (!digits) return null;
    // "#1753", "1753", "TB-1753" and "# 1753" are the same order; and it must be THIS customer's.
    const candidates = await db.order.findMany({ where: ownOrders(), orderBy: [{ orderedAt: "desc" }, { createdAt: "desc" }], take: 200 });
    const row = candidates.find((o) => o.orderNumber.replace(/\D/g, "") === digits);
    return row ? toOrderView(row) : null;
  }

  const learned = (message: string) => findLearned(message, GENERIC_WORDS);

  return { searchProducts, myOrders, findOrder, learned, productByHandle, productById, searchCollections };
}
