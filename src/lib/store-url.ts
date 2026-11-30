import { getActiveStore } from "./active-store";
import { shopifyFetch } from "./shopify";

/**
 * The active store's PUBLIC address (for example https://www.thebrasstown.com), as customers know it.
 * The store is connected through its *.myshopify.com address, which is not what customers should see, so the
 * real primary domain is read from Shopify. It is kept in memory (a few hours on success, a few minutes after a
 * failure) so a busy chat doesn't call Shopify for every greeting. The remembered address belongs to one store:
 * the moment a different store becomes active, it is ignored and looked up again. No database change is needed.
 */
const OK_TTL_MS = 6 * 60 * 60 * 1000;
const FAIL_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;
const ANY_STORE = "*";

type Cached = { storeId: string | null; url: string | null; at: number; ttl: number };
const holder = globalThis as unknown as { __waStoreUrl?: Cached };

/** Sets the remembered address directly (for whichever store is active). Used by tests so they never call Shopify. */
export function primeStoreUrl(url: string | null): void {
  holder.__waStoreUrl = { storeId: ANY_STORE, url, at: Date.now(), ttl: OK_TTL_MS };
}

export async function getStoreUrl(): Promise<string | null> {
  const store = await getActiveStore();
  const hit = holder.__waStoreUrl;
  if (hit && Date.now() - hit.at < hit.ttl && (hit.storeId === ANY_STORE || hit.storeId === (store?.id ?? null))) return hit.url;

  if (!store) {
    holder.__waStoreUrl = { storeId: null, url: null, at: Date.now(), ttl: FAIL_TTL_MS };
    return null;
  }

  try {
    const res = (await shopifyFetch(store, "shop.json?fields=domain", { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })) as {
      shop?: { domain?: string };
    };
    const host = res.shop?.domain?.trim().toLowerCase();
    if (host && /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host)) {
      holder.__waStoreUrl = { storeId: store.id, url: `https://${host}`, at: Date.now(), ttl: OK_TTL_MS };
      return `https://${host}`;
    }
  } catch (err) {
    console.warn(`[store-url] could not read the store's domain from Shopify, using the connected address: ${err instanceof Error ? err.message : "unknown error"}`);
  }

  // Shopify unreachable (or odd answer): the myshopify address still opens the store, so use that for now.
  const fallback = `https://${store.domain}`;
  holder.__waStoreUrl = { storeId: store.id, url: fallback, at: Date.now(), ttl: FAIL_TTL_MS };
  return fallback;
}

/** Link to one product on the store's real domain, or null when no store is connected. */
export async function productUrl(handle: string): Promise<string | null> {
  const base = await getStoreUrl();
  return base ? `${base}/products/${handle}` : null;
}
