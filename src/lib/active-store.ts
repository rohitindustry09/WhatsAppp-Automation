import type { ShopifyStore } from "@prisma/client";
import { db } from "./db";

/**
 * v1 uses one store at a time: the one connected most recently. Older connections stay saved (with their
 * orders and products) but are not used for the website address, the catalogue or syncing.
 * Connecting a store sets its createdAt to now, so reconnecting an older store makes it the active one again.
 */
export function getActiveStore(): Promise<ShopifyStore | null> {
  return db.shopifyStore.findFirst({ orderBy: { createdAt: "desc" } });
}
