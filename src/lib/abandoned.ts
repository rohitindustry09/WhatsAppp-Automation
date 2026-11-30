/**
 * Abandoned cart reminders. Shopify lists checkouts that were started and not finished; a customer who already chats
 * with the shop (or ordered before) and left a cart gets ONE reminder with their own cart link.
 *
 * Only people the shop already talks to are messaged: a stranger who typed a phone number into a checkout never agreed
 * to WhatsApp messages, and cold messages are what gets a number restricted. Needs the store key to be allowed to read
 * checkouts (Shopify: read_orders); without it the step reports that and does nothing.
 */
import type { ShopifyStore } from "@prisma/client";
import { db } from "./db";
import { enqueueMessage } from "./outbox";
import { normalizePhone } from "./phone";
import { shopifyFetch } from "./shopify";
import { renderTemplate } from "./template";
import { getWorkspace } from "./workspace";

export const ABANDONED_KEY = "abandoned_cart";
/** A cart older than this is not worth a reminder any more. */
const MAX_AGE_HOURS = 48;
const PAGE = 50;

export interface CheckoutPayload {
  id: number | string;
  abandoned_checkout_url?: string | null;
  phone?: string | null;
  completed_at?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  customer?: { phone?: string | null; first_name?: string | null } | null;
  shipping_address?: { phone?: string | null; first_name?: string | null } | null;
  billing_address?: { phone?: string | null } | null;
  line_items?: { title?: string; quantity?: number }[];
}

/** The unfinished checkouts of the last two days, newest last. */
export async function fetchAbandoned(store: ShopifyStore, now: Date = new Date()): Promise<CheckoutPayload[]> {
  const since = encodeURIComponent(new Date(now.getTime() - MAX_AGE_HOURS * 3_600_000).toISOString());
  const json = await shopifyFetch(store, `checkouts.json?limit=${PAGE}&created_at_min=${since}&status=open`);
  return ((json.checkouts as CheckoutPayload[] | undefined) ?? []).filter((c) => !c.completed_at);
}

const phoneOf = (c: CheckoutPayload): string | null => normalizePhone(c.phone ?? c.shipping_address?.phone ?? c.customer?.phone ?? c.billing_address?.phone);

const itemsText = (c: CheckoutPayload): string =>
  (c.line_items ?? [])
    .slice(0, 4)
    .map((i) => `• ${i.title ?? "Item"} × ${i.quantity ?? 1}`)
    .join("\n");

/** Sends the reminders that are due. Returns how many were queued. */
export async function sendAbandonedReminders(now: Date = new Date()): Promise<number> {
  const workspace = await getWorkspace();
  const automation = await db.automation.findUnique({ where: { workspaceId_key: { workspaceId: workspace.id, key: ABANDONED_KEY } } });
  if (!automation?.enabled) return 0;
  const waitUntil = now.getTime() - automation.delayMinutes * 60_000;
  let sent = 0;
  for (const store of await db.shopifyStore.findMany({ where: { workspaceId: workspace.id } })) {
    let checkouts: CheckoutPayload[];
    try {
      checkouts = await fetchAbandoned(store, now);
    } catch (err) {
      console.warn(`abandoned carts could not be read (${err instanceof Error ? err.message : err}); the store key may need permission to read checkouts`);
      continue;
    }
    for (const checkout of checkouts) {
      const url = checkout.abandoned_checkout_url;
      const idle = new Date(checkout.updated_at ?? checkout.created_at ?? now).getTime();
      const phone = phoneOf(checkout);
      if (!url || !phone || idle > waitUntil) continue;
      const checkoutId = String(checkout.id);
      if (await db.abandonedReminder.findUnique({ where: { checkoutId } })) continue;
      const contact = await db.contact.findUnique({ where: { workspaceId_phone: { workspaceId: workspace.id, phone } } });
      if (!contact || !contact.optedIn || contact.blocked) continue;
      // They bought in the meantime: no reminder.
      const bought = await db.order.count({ where: { contactId: contact.id, createdAt: { gte: new Date(checkout.created_at ?? idle) } } });
      await db.abandonedReminder.create({ data: { checkoutId, contactId: contact.id } });
      if (bought > 0) continue;
      const body = renderTemplate(automation.template, { name: contact.name?.split(" ")[0] ?? checkout.customer?.first_name ?? "there", store_name: workspace.name, items: itemsText(checkout), cart_link: url });
      await enqueueMessage({ contactId: contact.id, body, source: "automation" });
      sent += 1;
    }
  }
  return sent;
}
