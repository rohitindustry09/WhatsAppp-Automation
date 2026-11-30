/**
 * Live stock, asked of the store at the moment it matters (when a customer picks a quantity and before their checkout
 * link is made). The copy of the catalogue kept in this project is for speed; this makes sure a sale is never based on
 * a number that went stale. When the store cannot be reached, the saved copy is used instead (never an error to the customer).
 */
import { db } from "./db";
import { shopifyFetch } from "./shopify";
import { stockLimit } from "./shopify-import";

export interface LiveStock {
  /** How many can be bought; null when the store sets no limit */
  qty: number | null;
  inStock: boolean;
  price: string;
}

const LIVE_TIMEOUT_MS = 3_000;

type VariantRow = { id: string; title: string; price: string; inStock: boolean; qty?: number | null };

/** What the store says about one option right now, or null when it could not be asked in time. */
export async function liveStock(workspaceId: string, variantId: string): Promise<LiveStock | null> {
  if (!/^\d+$/.test(variantId)) return null;
  try {
    const store = await db.shopifyStore.findFirst({ where: { workspaceId } });
    if (!store) return null;
    const timeout = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), LIVE_TIMEOUT_MS).unref?.();
    });
    const json = await Promise.race([shopifyFetch(store, `variants/${variantId}.json?fields=id,price,inventory_quantity,inventory_management,inventory_policy`), timeout]);
    const v = (json as { variant?: { price: string; inventory_quantity?: number; inventory_management?: string | null; inventory_policy?: string } } | null)?.variant;
    if (!v) return null;
    const live: LiveStock = { qty: stockLimit(v), inStock: (v.inventory_quantity ?? 1) > 0, price: v.price };
    await saveLive(store.id, variantId, live);
    return live;
  } catch (err) {
    // The store says the option no longer exists (deleted or archived): it cannot be bought, whatever the saved copy says.
    if (/Shopify 404/.test(err instanceof Error ? err.message : "")) {
      const gone: LiveStock = { qty: 0, inStock: false, price: "0" };
      const store = await db.shopifyStore.findFirst({ where: { workspaceId } });
      if (store) await saveLive(store.id, variantId, gone);
      return gone;
    }
    return null;
  }
}

/** Keeps the saved copy in step with what was just learned. */
async function saveLive(storeId: string, variantId: string, live: LiveStock): Promise<void> {
  const product = await db.product.findFirst({ where: { storeId, variants: { contains: `"id":"${variantId}"` } } });
  if (!product) return;
  try {
    const variants = (JSON.parse(product.variants) as VariantRow[]).map((v) => (v.id === variantId ? { ...v, inStock: live.inStock, qty: live.qty, price: live.price } : v));
    await db.product.update({ where: { id: product.id }, data: { variants: JSON.stringify(variants), inStock: variants.some((v) => v.inStock) } });
  } catch {
    // the saved copy is only a convenience: a failure to update it must not stop the sale
  }
}
