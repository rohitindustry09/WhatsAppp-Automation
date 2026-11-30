/**
 * "Tell me when it is back in stock". A customer asks (in their own words) about a sold-out product, the bot remembers,
 * and when the store's stock refresh sees the product available again, ONE message goes to everyone who asked. It only
 * messages people who asked, so it is never a cold message.
 */
import { db } from "./db";
import { enqueueMessage } from "./outbox";
import { getStoreUrl } from "./store-url";

/** The customer asks to be told when a product is available again. */
export const NOTIFY_ME =
  /\bnotify\s+me\b|\b(?:let|inform|tell|alert|remind|ping|message|msg|whatsapp)\s+(?:me|us)\b[^.?!]{0,40}\b(?:back|restock\w*|available|in\s+stock|stock\s+(?:comes|aata))\b|\bwhen\b[^.?!]{0,25}\b(?:back\s+in\s+stock|restock\w*|available\s+again|stock\s+(?:comes|aayega))\b/i;

export const NOTIFY_OFFER = "Would you like me to suggest something similar? Or say *notify me* and I'll message you when it's back. 🔔";

const MAX_PER_RUN = 30;
const shortTitle = (title: string): string => (title.split(/\s[–—-]\s|\s\|\s|,/)[0] ?? title).trim();

/** Remembers that this customer wants to hear when this product is back. Asking twice changes nothing. */
export async function watchProduct(contactId: string, productId: string): Promise<void> {
  await db.stockWatch.upsert({ where: { contactId_productId: { contactId, productId } }, update: { notifiedAt: null }, create: { contactId, productId } });
}

/** Sends the "it is back" message to everyone waiting for a product that can be bought again. Returns how many were sent. */
export async function notifyRestocked(): Promise<number> {
  const waiting = await db.stockWatch.findMany({ where: { notifiedAt: null }, orderBy: { createdAt: "asc" }, take: 500 });
  if (waiting.length === 0) return 0;
  const products = await db.product.findMany({ where: { id: { in: [...new Set(waiting.map((w) => w.productId))] }, inStock: true } });
  const available = new Map(products.map((p) => [p.id, p]));
  const storeUrl = ((await getStoreUrl()) ?? "").replace(/\/+$/, "");
  let sent = 0;
  for (const watch of waiting) {
    const product = available.get(watch.productId);
    if (!product || sent >= MAX_PER_RUN) continue;
    const contact = await db.contact.findUnique({ where: { id: watch.contactId } });
    // Marked as handled first, so the message can never go out twice (even if sending it fails halfway).
    await db.stockWatch.update({ where: { id: watch.id }, data: { notifiedAt: new Date() } });
    if (!contact || !contact.optedIn || contact.blocked) continue;
    const first = contact.name?.split(" ")[0] ?? "there";
    const link = storeUrl ? `\n\n${storeUrl}/products/${product.handle}` : "";
    await enqueueMessage({ contactId: contact.id, body: `Good news ${first}! 🎉 *${shortTitle(product.title)}* is back in stock.${link}\n\nWould you like me to set up a checkout link for it? 🛒`, source: "automation" });
    sent += 1;
  }
  return sent;
}
