import type { Order, Contact, ShopifyStore } from "@prisma/client";
import { db } from "./db";
import { enqueueMessage } from "./outbox";
import { getStoreUrl } from "./store-url";
import { formatAddress, formatItems, renderTemplate, type Address, type OrderItem } from "./template";
import { getWorkspace } from "./workspace";

type OrderWithRelations = Order & { contact: Contact | null; store: ShopifyStore };

export function orderVars(order: OrderWithRelations, storeName: string) {
  const items = JSON.parse(order.itemsJson) as OrderItem[];
  const address = JSON.parse(order.addressJson) as Address;
  return {
    name: order.contact?.name?.split(" ")[0] ?? "there",
    order_no: order.orderNumber,
    items: formatItems(items),
    total: `${order.currency} ${order.total}`,
    address: formatAddress(address),
    tracking_url: order.trackingUrl ?? "",
    tracking_no: order.trackingNo ?? "",
    store_name: storeName,
    payment_method: order.isCOD ? "Cash on Delivery" : "Prepaid",
  };
}

/**
 * Fires an automation for an order if it is enabled and applicable.
 * The unique (automationId, orderId) log row guarantees it never fires twice.
 */
export async function runOrderAutomation(orderId: string, key: string, options: { immediate?: boolean } = {}): Promise<"sent" | "skipped"> {
  const workspace = await getWorkspace();
  const automation = await db.automation.findUnique({
    where: { workspaceId_key: { workspaceId: workspace.id, key } },
  });
  if (!automation || !automation.enabled) return "skipped";

  const order = await db.order.findUnique({
    where: { id: orderId },
    include: { contact: true, store: true },
  });
  if (!order?.contact) return "skipped";
  if (automation.codOnly && !order.isCOD) return "skipped";

  const contact = order.contact;
  if (!contact.optedIn || contact.blocked) return "skipped";

  // A review request links to the products' own pages: with no page to link to there is nothing to ask for.
  const links = key === REVIEW_KEY ? await reviewVars(order) : key === REORDER_KEY ? await reorderVars(order) : null;
  if (links && !(links.review_link || links.reorder_links)) return "skipped";
  const review = links;

  try {
    await db.automationLog.create({
      data: { automationId: automation.id, orderId, phone: contact.phone, status: "SENT" },
    });
  } catch {
    return "skipped"; // unique violation: already sent for this order
  }

  const body = renderTemplate(automation.template, { ...orderVars(order, workspace.name), store_url: (await getStoreUrl()) ?? "", ...(review ?? {}) });
  await enqueueMessage({
    contactId: contact.id,
    body,
    source: "automation",
    // `immediate`: the caller already waited the delay (the review scheduler), so it is not waited twice.
    sendAfter: new Date(Date.now() + (options.immediate ? 0 : automation.delayMinutes * 60_000)),
  });
  return "sent";
}

export const REVIEW_KEY = "review_request";
/** Judge.me's review box on a product page (its widget container), so the link lands on "Write a review". */
const REVIEW_ANCHOR = "#judgeme_product_reviews";
const MAX_REVIEW_PRODUCTS = 3;
/** Review requests are only sent for orders from the last month (an old order is not worth a review request). */
const REVIEW_WINDOW_DAYS = 30;

/** The product page of each product bought (up to three), found in the saved catalogue by name. */
async function productLinks(order: OrderWithRelations, anchor: string, only?: (tags: string) => boolean): Promise<string[]> {
  const storeUrl = ((await getStoreUrl()) ?? "").replace(/\/+$/, "");
  const titles = [...new Set((JSON.parse(order.itemsJson) as OrderItem[]).map((i) => i.title))];
  const links: string[] = [];
  if (!storeUrl) return links;
  for (const title of titles) {
    const product = await db.product.findFirst({ where: { storeId: order.storeId, title }, select: { handle: true, tags: true } });
    if (product && (!only || only(product.tags))) links.push(`${storeUrl}/products/${product.handle}${anchor}`);
    if (links.length >= MAX_REVIEW_PRODUCTS) break;
  }
  return links;
}

/** The review links of an order: each product's page, at the review box. */
export async function reviewVars(order: OrderWithRelations): Promise<{ review_link: string; review_links: string; reorder_links?: string }> {
  const links = await productLinks(order, REVIEW_ANCHOR);
  return { review_link: links[0] ?? "", review_links: links.join("\n") };
}

export const REORDER_KEY = "reorder_reminder";
/** A product is a refill when the shop tagged it so in Shopify. */
const isRefill = (tags: string): boolean => /(?:^|,)\s*(?:refill|reorder|consumable)\s*(?:,|$)/i.test(tags);
const REORDER_WINDOW_DAYS = 30;

/** The reorder links of an order: only the products tagged as refills. */
export async function reorderVars(order: OrderWithRelations): Promise<{ review_link: string; review_links: string; reorder_links: string }> {
  const links = await productLinks(order, "", isRefill);
  return { review_link: "", review_links: "", reorder_links: links.join("\n") };
}

/** Shipped orders that are due a reorder reminder: placed N days ago (and up to a month more), with at least one refill product. */
export async function dueReorderReminders(limit = 20, now: Date = new Date()) {
  const workspace = await getWorkspace();
  const automation = await db.automation.findUnique({ where: { workspaceId_key: { workspaceId: workspace.id, key: REORDER_KEY } } });
  if (!automation?.enabled) return [];
  const placedBefore = new Date(now.getTime() - automation.delayMinutes * 60_000);
  const placedAfter = new Date(placedBefore.getTime() - REORDER_WINDOW_DAYS * 86_400_000);
  const asked = (await db.automationLog.findMany({ where: { automationId: automation.id, orderId: { not: null } }, select: { orderId: true } })).flatMap((l) => (l.orderId ? [l.orderId] : []));
  const orders = await db.order.findMany({
    where: { fulfillment: "fulfilled", codStatus: { not: "CANCELLED" }, createdAt: { lte: placedBefore, gte: placedAfter }, contact: { optedIn: true, blocked: false }, NOT: { contactId: null }, id: { notIn: asked } },
    include: { contact: true, store: true },
    orderBy: { createdAt: "asc" },
    take: limit * 5,
  });
  const due = [];
  for (const order of orders) {
    if ((await reorderVars(order)).reorder_links) due.push(order);
    if (due.length >= limit) break;
  }
  return due;
}

/** Sends the reorder reminders that are due (run now and then by the worker). */
export async function sendDueReorderReminders(): Promise<number> {
  let sent = 0;
  for (const order of await dueReorderReminders()) {
    if ((await runOrderAutomation(order.id, REORDER_KEY, { immediate: true })) === "sent") sent += 1;
  }
  return sent;
}

/**
 * Orders that are due a review request: shipped, not cancelled, placed between a month ago and the set number of days
 * ago, belonging to someone we can message, and not asked before.
 */
export async function dueReviewRequests(limit = 20, now: Date = new Date()) {
  const workspace = await getWorkspace();
  const automation = await db.automation.findUnique({ where: { workspaceId_key: { workspaceId: workspace.id, key: REVIEW_KEY } } });
  if (!automation?.enabled) return [];
  const placedBefore = new Date(now.getTime() - automation.delayMinutes * 60_000);
  const placedAfter = new Date(placedBefore.getTime() - REVIEW_WINDOW_DAYS * 86_400_000);
  return db.order.findMany({
    where: {
      fulfillment: "fulfilled",
      codStatus: { not: "CANCELLED" },
      createdAt: { lte: placedBefore, gte: placedAfter },
      contact: { optedIn: true, blocked: false },
      NOT: { contactId: null },
      id: { notIn: (await db.automationLog.findMany({ where: { automationId: automation.id, orderId: { not: null } }, select: { orderId: true } })).flatMap((l) => (l.orderId ? [l.orderId] : [])) },
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
}

/** Sends the review requests that are due (run now and then by the worker). */
export async function sendDueReviewRequests(): Promise<number> {
  let sent = 0;
  for (const order of await dueReviewRequests()) {
    if ((await runOrderAutomation(order.id, REVIEW_KEY, { immediate: true })) === "sent") sent += 1;
  }
  return sent;
}
