import type { ShopifyStore } from "@prisma/client";
import { db } from "./db";
import { formatSpecs, type MetafieldNode } from "./metafields";
import { shopifyFetchPage, shopifyGraphql, upsertOrder, type ShopifyOrderPayload } from "./shopify";

/** full = every product and every order, ever; changes = only what changed since the last successful import. */
export type ImportMode = "full" | "changes";

export interface ImportProgress {
  state: "idle" | "running" | "done" | "failed";
  mode: ImportMode | null;
  phase: string;
  products: number;
  orders: number;
  /** Expected totals (from Shopify's count endpoints), for a progress bar; null when unknown */
  productsTotal: number | null;
  ordersTotal: number | null;
  /** Products deleted locally because they no longer exist (or are no longer active) at Shopify */
  removed: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  warnings: string[];
}

interface ProductPayload {
  id: number;
  title: string;
  handle: string;
  variants: { id?: number; title?: string; price: string; inventory_quantity?: number; inventory_management?: string | null; inventory_policy?: string }[];
  image?: { src: string } | null;
  product_type?: string;
  vendor?: string;
  /** Comma-separated by Shopify */
  tags?: string;
  body_html?: string | null;
}

const DESCRIPTION_CHARS = 2500;
const MAX_VARIANTS = 30;

/** Shopify descriptions are HTML: plain text with paragraphs on their own lines and list items as "• " lines. */
export function plainText(html: string | null | undefined): string {
  return (html ?? "")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<(?:br|\/p|\/li|\/h\d|\/div|\/tr|\/ul|\/ol)\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, DESCRIPTION_CHARS);
}

const PAGE = 250;
/** A changes sync re-reads a little before the last import so nothing that changed during it is missed. */
const OVERLAP_MS = 10 * 60_000;
const DELETE_CHUNK = 500;

const g = globalThis as unknown as { __shopifyImport?: ImportProgress };

const idle = (): ImportProgress => ({
  state: "idle",
  mode: null,
  phase: "",
  products: 0,
  orders: 0,
  productsTotal: null,
  ordersTotal: null,
  removed: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
  warnings: [],
});

/** A copy of the current import's progress, safe to send to the browser. */
export const getImportProgress = (): ImportProgress => {
  const p = g.__shopifyImport ?? idle();
  return { ...p, warnings: [...p.warnings] };
};

/**
 * How many of a variant can be bought right now: its stock when the store tracks it and does not sell past zero,
 * otherwise null (no limit the bot should enforce).
 */
export function stockLimit(v: { inventory_quantity?: number; inventory_management?: string | null; inventory_policy?: string }): number | null {
  if (!v.inventory_management || v.inventory_policy === "continue" || typeof v.inventory_quantity !== "number") return null;
  return Math.max(0, Math.floor(v.inventory_quantity));
}

/** The options of a product as we keep them: id, title, price, whether it can be bought, and how many. */
function variantsJson(variants: ProductPayload["variants"]): string {
  return JSON.stringify(
    variants
      .filter((v) => v.id !== undefined)
      .slice(0, MAX_VARIANTS)
      .map((v) => ({ id: String(v.id), title: v.title ?? "", price: v.price, inStock: (v.inventory_quantity ?? 1) > 0, qty: stockLimit(v) })),
  );
}

/**
 * A quick refresh of prices and stock for every product (one small request per 250 products, nothing else is read).
 * Run often in the background so what customers are told stays close to the store, between the full imports.
 */
export async function refreshStock(store: ShopifyStore): Promise<number> {
  let url: string | null = `products.json?limit=${PAGE}&status=active&fields=id,variants`;
  let updated = 0;
  // What is saved now, so that only products whose price or stock really changed are written (a big catalogue would
  // otherwise be thousands of writes every few minutes, holding up the customers' chats).
  const saved = new Map((await db.product.findMany({ where: { storeId: store.id }, select: { id: true, shopifyId: true, price: true, inStock: true, variants: true } })).map((p) => [p.shopifyId, p]));
  while (url) {
    const { json, next }: { json: Record<string, unknown>; next: string | null } = await shopifyFetchPage(store, url);
    const rows = (json.products as Pick<ProductPayload, "id" | "variants">[] | undefined) ?? [];
    const changes = [];
    for (const p of rows) {
      const before = saved.get(String(p.id));
      const data = { price: p.variants[0]?.price ?? "0", inStock: p.variants.some((v) => (v.inventory_quantity ?? 1) > 0), variants: variantsJson(p.variants) };
      if (before && (before.price !== data.price || before.inStock !== data.inStock || before.variants !== data.variants)) changes.push(db.product.update({ where: { id: before.id }, data }));
    }
    if (changes.length > 0) await db.$transaction(changes);
    updated += changes.length;
    url = next;
  }
  return updated;
}

/** What we keep of one product: enough to answer customers instantly without asking Shopify. */
export function productData(p: ProductPayload) {
  return {
    title: p.title,
    handle: p.handle,
    price: p.variants[0]?.price ?? "0",
    imageUrl: p.image?.src ?? null,
    inStock: p.variants.some((v) => (v.inventory_quantity ?? 1) > 0),
    // What a checkout link needs: each option with its id, price and whether it can be bought now.
    variants: variantsJson(p.variants),
    productType: (p.product_type ?? "").trim(),
    vendor: (p.vendor ?? "").trim(),
    tags: (p.tags ?? "").trim(),
    description: plainText(p.body_html),
  };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function begin(mode: ImportMode): ImportProgress {
  if (g.__shopifyImport?.state === "running") throw new Error("An import is already running");
  const progress: ImportProgress = { ...idle(), state: "running", mode, phase: "Starting", startedAt: new Date().toISOString() };
  g.__shopifyImport = progress;
  return progress;
}

async function count(store: ShopifyStore, path: string): Promise<number | null> {
  try {
    const { json } = await shopifyFetchPage(store, path);
    return typeof json.count === "number" ? json.count : null;
  } catch {
    return null; // only used for the progress bar
  }
}

/** Without read_all_orders Shopify only returns the last 60 days, silently: say so instead of looking complete. */
async function scopeWarnings(store: ShopifyStore): Promise<string[]> {
  try {
    const { json } = await shopifyFetchPage(store, "/admin/oauth/access_scopes.json");
    const handles = ((json.access_scopes as { handle: string }[] | undefined) ?? []).map((s) => s.handle);
    return handles.includes("read_all_orders")
      ? []
      : ["This access token cannot read orders older than 60 days (it needs the read_all_orders permission), so only recent orders were imported."];
  } catch {
    return [];
  }
}

/**
 * A changes sync only asks for ACTIVE products that changed, so a product archived or turned into a draft would never
 * show up and would keep being quoted. Ask for the recently changed non-active ones too and drop them locally.
 */
async function removeDeactivated(store: ShopifyStore, since: string, progress: ImportProgress) {
  for (const status of ["archived", "draft"]) {
    let url: string | null = `products.json?limit=${PAGE}&status=${status}&fields=id&updated_at_min=${encodeURIComponent(since)}`;
    while (url) {
      const { json, next }: { json: Record<string, unknown>; next: string | null } = await shopifyFetchPage(store, url);
      const ids = ((json.products as { id: number }[] | undefined) ?? []).map((p) => String(p.id));
      if (ids.length) progress.removed += (await db.product.deleteMany({ where: { storeId: store.id, shopifyId: { in: ids } } })).count;
      url = next;
    }
  }
}

async function importProducts(store: ShopifyStore, since: string | null, progress: ImportProgress, seen: Set<string>) {
  let url: string | null = `products.json?limit=${PAGE}&status=active${since ? `&updated_at_min=${encodeURIComponent(since)}` : ""}`;
  for (let page = 1; url; page++) {
    progress.phase = `Reading products (page ${page})`;
    const { json, next } = await shopifyFetchPage(store, url);
    const rows = (json.products as ProductPayload[] | undefined) ?? [];
    await db.$transaction(
      rows.map((p) => {
        const data = productData(p);
        return db.product.upsert({
          where: { storeId_shopifyId: { storeId: store.id, shopifyId: String(p.id) } },
          update: data,
          create: { ...data, storeId: store.id, shopifyId: String(p.id) },
        });
      }),
    );
    for (const p of rows) seen.add(String(p.id));
    progress.products += rows.length;
    url = next;
  }
}

interface CollectionPayload {
  id: number;
  title: string;
  handle: string;
}

/**
 * Collections and which products are in them (custom and smart ones). Shopify has no "collections of a product" list,
 * so each collection's products are read, then written onto the products. Rebuilt on every import (it is small), so a
 * product moved between collections is always right.
 */
async function importCollections(store: ShopifyStore, progress: ImportProgress) {
  const collections: CollectionPayload[] = [];
  for (const kind of ["custom_collections", "smart_collections"]) {
    let url: string | null = `${kind}.json?limit=${PAGE}&fields=id,title,handle`;
    while (url) {
      const { json, next }: { json: Record<string, unknown>; next: string | null } = await shopifyFetchPage(store, url);
      collections.push(...((json[kind] as CollectionPayload[] | undefined) ?? []));
      url = next;
    }
  }
  // No early return for a store with no collections: whatever was kept from before must be cleared too.
  const titlesByProduct = new Map<string, string[]>();
  for (const [i, c] of collections.entries()) {
    progress.phase = `Reading collections (${i + 1} of ${collections.length})`;
    let url: string | null = `collections/${c.id}/products.json?limit=${PAGE}&fields=id`;
    while (url) {
      const { json, next }: { json: Record<string, unknown>; next: string | null } = await shopifyFetchPage(store, url);
      for (const p of (json.products as { id: number }[] | undefined) ?? []) {
        const key = String(p.id);
        titlesByProduct.set(key, [...(titlesByProduct.get(key) ?? []), c.title]);
      }
      url = next;
    }
  }

  await db.$transaction(
    collections.map((c) =>
      db.collection.upsert({
        where: { storeId_shopifyId: { storeId: store.id, shopifyId: String(c.id) } },
        update: { title: c.title, handle: c.handle },
        create: { storeId: store.id, shopifyId: String(c.id), title: c.title, handle: c.handle },
      }),
    ),
  );
  const keep = collections.map((c) => String(c.id));
  await db.collection.deleteMany({ where: { storeId: store.id, shopifyId: { notIn: keep } } });

  const local = await db.product.findMany({ where: { storeId: store.id }, select: { id: true, shopifyId: true, collections: true } });
  const changed = local
    .map((p) => ({ id: p.id, value: (titlesByProduct.get(p.shopifyId) ?? []).length ? `|${[...new Set(titlesByProduct.get(p.shopifyId))].join("|")}|` : "", old: p.collections }))
    .filter((p) => p.value !== p.old);
  for (let i = 0; i < changed.length; i += DELETE_CHUNK) {
    await db.$transaction(changed.slice(i, i + DELETE_CHUNK).map((p) => db.product.update({ where: { id: p.id }, data: { collections: p.value } })));
  }
}

const METAFIELD_QUERY = `query ($cursor: String, $q: String) {
  products(first: 30, after: $cursor, query: $q) {
    pageInfo { hasNextPage endCursor }
    nodes { id metafields(first: 20) { nodes { namespace key type value definition { name } } } }
  }
}`;
/** What one page of that query may cost at most (30 products x 20 metafields, plus the products themselves) */
const METAFIELD_PAGE_COST = 650;

/**
 * The product page details (dimensions, material, care and every other metafield) for the products a sync covers.
 * Shopify limits how much a call may cost, so this waits when its allowance runs low; the first full import of a big
 * store therefore takes a few minutes more, later syncs only read what changed.
 */
async function importMetafields(store: ShopifyStore, since: string | null, progress: ImportProgress) {
  const q = `status:active${since ? ` updated_at:>='${since}'` : ""}`;
  let cursor: string | null = null;
  for (let page = 1; ; page++) {
    progress.phase = `Reading product details (page ${page})`;
    const { data, available, restoreRate } = await shopifyGraphql(store, METAFIELD_QUERY, { cursor, q });
    const products = data.products as { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { id: string; metafields: { nodes: MetafieldNode[] } }[] };
    await db.$transaction(
      products.nodes.map((p) =>
        db.product.updateMany({ where: { storeId: store.id, shopifyId: p.id.replace(/^gid:\/\/shopify\/Product\//, "") }, data: { specs: formatSpecs(p.metafields.nodes) } }),
      ),
    );
    if (!products.pageInfo.hasNextPage || !products.pageInfo.endCursor) return;
    cursor = products.pageInfo.endCursor;
    if (available !== null && restoreRate && available < METAFIELD_PAGE_COST) {
      await new Promise((r) => setTimeout(r, Math.ceil(((METAFIELD_PAGE_COST - available) / restoreRate) * 1000)));
    }
  }
}

async function importOrders(store: ShopifyStore, since: string | null, progress: ImportProgress) {
  let url: string | null = `orders.json?status=any&limit=${PAGE}${since ? `&updated_at_min=${encodeURIComponent(since)}` : ""}`;
  let failed = 0;
  let firstError = "";
  for (let page = 1; url; page++) {
    progress.phase = `Reading orders (page ${page})`;
    const { json, next } = await shopifyFetchPage(store, url);
    // Historical orders are stored only: upsertOrder sends no customer message.
    for (const o of (json.orders as ShopifyOrderPayload[] | undefined) ?? []) {
      try {
        await upsertOrder(store, o);
        progress.orders++;
      } catch (err) {
        failed++;
        firstError ||= message(err);
      }
    }
    url = next;
  }
  if (failed > 0) progress.warnings.push(`${failed} orders could not be stored (first error: ${firstError}).`);
}

/** After a COMPLETE full import: delete local products that Shopify no longer lists. Never runs on a partial read. */
async function removeStale(store: ShopifyStore, seen: Set<string>): Promise<number> {
  if (seen.size === 0) return 0; // an empty answer is more likely a problem than a store with no products
  const local = await db.product.findMany({ where: { storeId: store.id }, select: { id: true, shopifyId: true } });
  const stale = local.filter((p) => !seen.has(p.shopifyId)).map((p) => p.id);
  for (let i = 0; i < stale.length; i += DELETE_CHUNK) {
    await db.product.deleteMany({ where: { id: { in: stale.slice(i, i + DELETE_CHUNK) } } });
  }
  return stale.length;
}

async function execute(store: ShopifyStore, requested: ImportMode, progress: ImportProgress): Promise<ImportProgress> {
  const startedAt = new Date();
  try {
    // A changes sync needs a point to start from; without one the first import has to be the full one.
    const mode: ImportMode = requested === "changes" && store.lastSyncAt ? "changes" : "full";
    progress.mode = mode;
    const since = mode === "changes" && store.lastSyncAt ? new Date(store.lastSyncAt.getTime() - OVERLAP_MS).toISOString() : null;

    if (mode === "full") progress.warnings.push(...(await scopeWarnings(store)));
    [progress.productsTotal, progress.ordersTotal] = await Promise.all([
      mode === "full" ? count(store, "products/count.json?status=active") : null,
      mode === "full" ? count(store, "orders/count.json?status=any") : null,
    ]);

    const seen = new Set<string>();
    await importProducts(store, since, progress, seen);
    if (since) await removeDeactivated(store, since, progress);
    try {
      await importMetafields(store, since, progress);
    } catch (err) {
      progress.warnings.push(`Product details (metafields) could not be read (${message(err)}), so answers will use only the description.`);
    }
    try {
      await importCollections(store, progress);
    } catch (err) {
      progress.warnings.push(`Collections could not be read (${message(err)}), so questions about collections will not work.`);
    }
    await importOrders(store, since, progress);
    if (mode === "full") {
      progress.phase = "Removing products that no longer exist";
      progress.removed = await removeStale(store, seen);
    }

    // Marked as of when it STARTED, so anything that changed while it ran is picked up next time.
    await db.shopifyStore.update({ where: { id: store.id }, data: { lastSyncAt: startedAt } });
    progress.state = "done";
    progress.phase = "Done";
  } catch (err) {
    progress.state = "failed";
    progress.phase = "Failed";
    progress.error = message(err);
  }
  progress.finishedAt = new Date().toISOString();
  return { ...progress, warnings: [...progress.warnings] };
}

/** Runs an import and waits for it (used by tests and scripts). Throws if one is already running. */
export const runImport = (store: ShopifyStore, mode: ImportMode): Promise<ImportProgress> => execute(store, mode, begin(mode));

/** Starts an import in the background and returns at once; follow it with getImportProgress(). */
export function startImport(store: ShopifyStore, mode: ImportMode): ImportProgress {
  const progress = begin(mode);
  void execute(store, mode, progress);
  return getImportProgress();
}
