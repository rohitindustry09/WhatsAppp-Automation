/**
 * Review requests to customers whose order was delivered, however long ago (1, 2, 3 years or more).
 *
 * The orders come from the saved copy of the store (read-only). An order counts as delivered when Shopify's carrier
 * tracking says so; the wider setting also counts orders that were shipped long enough ago that they surely arrived
 * (carrier tracking is often missing on old orders). Orders that failed delivery, were refunded or cancelled never count.
 * One customer is one row, however many orders they have, and each order is asked once per channel.
 */
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { enqueueMessage } from "./outbox";
import { normalizePhone } from "./phone";
import { renderReview, type ReviewVars } from "./review-template";
import { getStoreUrl } from "./store-url";
import type { OrderItem } from "./template";
import { getWorkspace } from "./workspace";

export type DeliveredMode = "confirmed" | "probable";

export interface ReviewFilters {
  /** confirmed: Shopify says delivered. probable: also shipped 14+ days ago with no problem reported. */
  mode: DeliveredMode;
  /** Ordered at least this many days ago */
  olderThanDays?: number;
  /** Ordered at most this many days ago */
  newerThanDays?: number;
  q?: string;
  /** Leave out customers who were already asked on every channel */
  hideAsked: boolean;
}

export interface ReviewOrder {
  id: string;
  number: string;
  orderedAt: Date;
  delivery: string;
  products: string[];
}

export interface ReviewCustomer {
  key: string;
  name: string;
  firstName: string;
  phone: string;
  email: string;
  orders: ReviewOrder[];
  askedWhatsApp: boolean;
  askedEmail: boolean;
  optedOut: boolean;
}

/** Shipped this long ago with no trouble reported: counted as delivered in the wider setting. */
export const PROBABLE_AFTER_DAYS = 14;
const NOT_DELIVERED = ["failure", "attempted_delivery", "ready_for_pickup"];
const MAX_ORDERS = 20_000;
const MAX_RECIPIENTS = 5_000;
const DAY = 86_400_000;

const nameOf = (title: string): string => (title.split(/\s[–—-]\s|\s\|\s|,/)[0] ?? title).trim().slice(0, 70);
const tail = (phone: string): string => phone.replace(/\D/g, "").slice(-10);
const productsOf = (json: string): string[] => {
  try {
    return [...new Set((JSON.parse(json) as OrderItem[]).map((i) => i.title))];
  } catch {
    return [];
  }
};

export interface CandidateResult {
  customers: ReviewCustomer[];
  /** Delivered orders that carry no phone number and no email (Shopify keeps them hidden, or the customer gave none) */
  ordersWithoutContact: number;
  /** Orders saved before dates were kept: a full import brings them in */
  needsReimport: number;
}

/** The customers to ask, newest first, from the delivered orders that match the filters. */
export async function findCandidates(filters: ReviewFilters, now: Date = new Date()): Promise<CandidateResult> {
  const where: Prisma.OrderWhereInput = {
    fulfillment: { in: ["fulfilled", "FULFILLED"] },
    financial: { notIn: ["voided", "refunded"] },
    codStatus: { not: "CANCELLED" },
    orderedAt: {
      not: null,
      ...(filters.olderThanDays !== undefined ? { lte: new Date(now.getTime() - filters.olderThanDays * DAY) } : {}),
      ...(filters.newerThanDays !== undefined ? { gte: new Date(now.getTime() - filters.newerThanDays * DAY) } : {}),
    },
    ...(filters.mode === "confirmed"
      ? { deliveryStatus: "delivered" }
      : { OR: [{ deliveryStatus: "delivered" }, { deliveryStatus: { notIn: NOT_DELIVERED }, orderedAt: { lte: new Date(now.getTime() - PROBABLE_AFTER_DAYS * DAY) } }] }),
  };
  // `orderedAt` is constrained twice in "probable" (range and age): the narrower one wins in the query below.
  if (filters.mode === "probable") {
    where.AND = [{ orderedAt: where.orderedAt }];
    delete where.orderedAt;
  }

  const orders = await db.order.findMany({
    where,
    orderBy: { orderedAt: "desc" },
    take: MAX_ORDERS,
    select: { id: true, orderNumber: true, orderedAt: true, deliveryStatus: true, itemsJson: true, customerName: true, customerPhone: true, customerEmail: true, contact: { select: { name: true, phone: true, email: true, optedIn: true, blocked: true } } },
  });
  const needsReimport = await db.order.count({ where: { orderedAt: null, fulfillment: { in: ["fulfilled", "FULFILLED"] } } });

  const invites = await db.reviewInvite.findMany({ where: { orderId: { in: orders.map((o) => o.id) } }, select: { orderId: true, channel: true } });
  const asked = new Map<string, Set<string>>();
  for (const i of invites) (asked.get(i.orderId) ?? asked.set(i.orderId, new Set()).get(i.orderId)!).add(i.channel);

  const byKey = new Map<string, ReviewCustomer>();
  let ordersWithoutContact = 0;
  for (const o of orders) {
    const phone = normalizePhone(o.customerPhone || o.contact?.phone) ?? "";
    const email = (o.customerEmail || o.contact?.email || "").trim().toLowerCase();
    if (!phone && !email) {
      ordersWithoutContact += 1;
      continue;
    }
    const key = phone ? `p${tail(phone)}` : `e${email}`;
    const name = o.customerName || o.contact?.name || "";
    const customer =
      byKey.get(key) ??
      byKey
        .set(key, { key, name, firstName: name.split(" ")[0] ?? "", phone, email, orders: [], askedWhatsApp: true, askedEmail: true, optedOut: Boolean(o.contact && (!o.contact.optedIn || o.contact.blocked)) })
        .get(key)!;
    if (!customer.name && name) Object.assign(customer, { name, firstName: name.split(" ")[0] ?? "" });
    if (!customer.email && email) customer.email = email;
    if (!customer.phone && phone) customer.phone = phone;
    customer.orders.push({ id: o.id, number: o.orderNumber, orderedAt: o.orderedAt as Date, delivery: o.deliveryStatus, products: productsOf(o.itemsJson).map(nameOf) });
    const done = asked.get(o.id);
    customer.askedWhatsApp &&= Boolean(done?.has("whatsapp"));
    customer.askedEmail &&= Boolean(done?.has("email"));
  }

  const q = (filters.q ?? "").trim().toLowerCase();
  const digits = q.replace(/\D/g, "");
  let customers = [...byKey.values()].filter((c) => {
    if (filters.hideAsked) {
      // Asked on every channel they can be reached on: nothing left to send.
      const needsWhatsApp = Boolean(c.phone) && !c.askedWhatsApp;
      const needsEmail = Boolean(c.email) && !c.askedEmail;
      if (!needsWhatsApp && !needsEmail) return false;
    }
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.email.includes(q) ||
      (digits.length >= 3 && c.phone.includes(digits)) ||
      c.orders.some((o) => o.number.toLowerCase().includes(q) || o.products.some((p) => p.toLowerCase().includes(q)))
    );
  });
  customers = customers.sort((a, b) => (b.orders[0]?.orderedAt.getTime() ?? 0) - (a.orders[0]?.orderedAt.getTime() ?? 0));
  return { customers, ordersWithoutContact, needsReimport };
}

const cache = new Map<string, { at: number; result: CandidateResult }>();
const CACHE_MS = 30_000;

/** The same list for repeated page loads and keystrokes within half a minute (the list is rebuilt from thousands of orders). */
export async function findCandidatesCached(filters: ReviewFilters): Promise<CandidateResult> {
  const key = JSON.stringify(filters);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.result;
  const result = await findCandidates(filters);
  if (cache.size >= 20) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: Date.now(), result });
  return result;
}

export const clearCandidateCache = (): void => cache.clear();

/** The review page of each product (found in the saved catalogue by name), by short product name. */
export async function reviewLinkMap(titles: string[]): Promise<Map<string, string>> {
  const storeUrl = ((await getStoreUrl()) ?? "").replace(/\/+$/, "");
  const map = new Map<string, string>();
  if (!storeUrl || titles.length === 0) return map;
  const products = await db.product.findMany({ where: { OR: titles.slice(0, 500).map((t) => ({ title: { startsWith: t } })) }, select: { title: true, handle: true } });
  for (const t of titles) {
    const hit = products.find((p) => nameOf(p.title) === t);
    if (hit) map.set(t, `${storeUrl}/products/${hit.handle}#judgeme_product_reviews`);
  }
  return map;
}

/** What goes into a customer's message: their latest products (up to three) and each product's review page. */
export function varsFor(customer: ReviewCustomer, links: Map<string, string>, storeName: string): ReviewVars {
  const products = [...new Set(customer.orders.flatMap((o) => o.products))].slice(0, 3);
  return {
    name: customer.firstName,
    fullName: customer.name,
    products,
    links: products.map((p) => links.get(p)).filter((l): l is string => Boolean(l)),
    orderNo: customer.orders[0]?.number ?? "",
    storeName,
  };
}

export interface SendInput {
  filters: ReviewFilters;
  /** Only these customers (their keys from the list); all matching when left out */
  keys?: string[];
  channels: ("whatsapp" | "email")[];
  whatsappBody: string;
  emailSubject: string;
  emailBody: string;
  name: string;
}

export interface SendResult {
  campaignId: string | null;
  whatsapp: number;
  email: number;
  skipped: { noPhone: number; noEmail: number; optedOut: number; alreadyAsked: number; notOnTestList: number };
}

/** Remembers that these orders were asked on this channel (asking again about the same order is never done). */
async function markAsked(orderIds: string[], channel: "whatsapp" | "email"): Promise<void> {
  for (const orderId of orderIds) {
    await db.reviewInvite.upsert({ where: { orderId_channel: { orderId, channel } }, update: {}, create: { orderId, channel } });
  }
}

const MIN_GAP_MS = 6_000;
const MAX_GAP_MS = 14_000;
const EMAIL_GAP_MS = 4_000;

/** Queues the review requests. WhatsApp ones go through the same paced, safe sending as broadcasts. */
export async function sendReviewRequests(input: SendInput, now: Date = new Date()): Promise<SendResult> {
  const workspace = await getWorkspace();
  const { customers } = await findCandidates({ ...input.filters, hideAsked: false }, now);
  const wanted = input.keys ? customers.filter((c) => input.keys?.includes(c.key)) : customers;
  const chosen = wanted.slice(0, MAX_RECIPIENTS);
  const links = await reviewLinkMap([...new Set(chosen.flatMap((c) => c.orders.flatMap((o) => o.products)))]);
  const result: SendResult = { campaignId: null, whatsapp: 0, email: 0, skipped: { noPhone: 0, noEmail: 0, optedOut: 0, alreadyAsked: 0, notOnTestList: 0 } };

  const campaign = input.channels.includes("whatsapp") ? await db.campaign.create({ data: { workspaceId: workspace.id, name: input.name, body: input.whatsappBody, status: "RUNNING" } }) : null;
  result.campaignId = campaign?.id ?? null;
  let at = now.getTime();
  let emailAt = now.getTime();

  for (const customer of chosen) {
    const vars = varsFor(customer, links, workspace.name);
    const orderIds = customer.orders.map((o) => o.id);
    const asked = async (channel: string) => (await db.reviewInvite.count({ where: { orderId: { in: orderIds }, channel } })) === orderIds.length;

    if (input.channels.includes("whatsapp")) {
      if (!customer.phone) result.skipped.noPhone += 1;
      else if (customer.optedOut) result.skipped.optedOut += 1;
      else if (await asked("whatsapp")) result.skipped.alreadyAsked += 1;
      else if (campaign) {
        const contact =
          (await db.contact.findUnique({ where: { workspaceId_phone: { workspaceId: workspace.id, phone: customer.phone } } })) ??
          (await db.contact.create({ data: { workspaceId: workspace.id, phone: customer.phone, name: customer.name || null, email: customer.email || null } }));
        if (!contact.optedIn || contact.blocked) {
          result.skipped.optedOut += 1;
        } else {
          at += MIN_GAP_MS + Math.random() * (MAX_GAP_MS - MIN_GAP_MS);
          const message = await enqueueMessage({ contactId: contact.id, body: renderReview(input.whatsappBody, vars), source: "campaign", campaignId: campaign.id, sendAfter: new Date(at) });
          if (!message) {
            // Not on the list of numbers the automation may talk to (team testing): left alone.
            result.skipped.notOnTestList += 1;
            await db.campaignRecipient.create({ data: { campaignId: campaign.id, contactId: contact.id, status: "SKIPPED" } });
          } else {
            await db.campaignRecipient.create({ data: { campaignId: campaign.id, contactId: contact.id, messageId: message.id } });
            await markAsked(orderIds, "whatsapp");
            result.whatsapp += 1;
          }
        }
      }
    }

    if (input.channels.includes("email")) {
      if (!customer.email) result.skipped.noEmail += 1;
      else if (await asked("email")) result.skipped.alreadyAsked += 1;
      else {
        emailAt += EMAIL_GAP_MS;
        await db.emailJob.create({ data: { toEmail: customer.email, toName: customer.name, subject: renderReview(input.emailSubject, vars).replace(/\s+/g, " "), body: renderReview(input.emailBody, vars), sendAfter: new Date(emailAt) } });
        await markAsked(orderIds, "email");
        result.email += 1;
      }
    }
  }
  clearCandidateCache();
  if (campaign && result.whatsapp === 0) await db.campaign.update({ where: { id: campaign.id }, data: { status: "DONE" } });
  return result;
}
