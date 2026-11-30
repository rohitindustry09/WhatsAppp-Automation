import type { ShopifyStore } from "@prisma/client";
import { db } from "./db";
import { decrypt } from "./crypto";
import { normalizePhone } from "./phone";
import type { Address, OrderItem } from "./template";
import { getWorkspace } from "./workspace";

const API_VERSION = "2025-01";
const COD_PATTERN = /cash on delivery|\bcod\b/i;

export interface ShopifyOrderPayload {
  id: number;
  name: string;
  total_price: string;
  currency: string;
  phone?: string | null;
  financial_status?: string | null;
  fulfillment_status?: string | null;
  payment_gateway_names?: string[];
  line_items?: { title: string; quantity: number; price: string }[];
  shipping_address?: (Address & { phone?: string }) | null;
  billing_address?: { name?: string; phone?: string } | null;
  customer?: { id: number; first_name?: string; last_name?: string; email?: string; phone?: string; default_address?: { phone?: string } | null } | null;
  created_at?: string | null;
  email?: string | null;
  contact_email?: string | null;
  tags?: string | null;
  fulfillments?: { shipment_status?: string | null; tracking_number?: string | null }[];
}

/** Where the parcel is, as Shopify reports it (the latest fulfilment), or "tracking_added" when only a number exists. */
function deliveryStatusOf(o: ShopifyOrderPayload): string {
  const latest = [...(o.fulfillments ?? [])].reverse().find((f) => f.shipment_status || f.tracking_number);
  return latest?.shipment_status ?? (latest?.tracking_number ? "tracking_added" : "");
}

/** Where the store's API lives. SHOPIFY_API_BASE exists only so tests can point at a fake Shopify. */
const apiBase = (store: Pick<ShopifyStore, "domain">) => process.env.SHOPIFY_API_BASE ?? `https://${store.domain}`;

export async function shopifyFetch(store: ShopifyStore, path: string, init: RequestInit = {}) {
  const res = await fetch(`${apiBase(store)}/admin/api/${API_VERSION}/${path}`, {
    ...init,
    headers: {
      "X-Shopify-Access-Token": decrypt(store.accessToken),
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  if (!res.ok) throw new Error(`Shopify ${res.status} on ${path}`);
  return res.json() as Promise<Record<string, unknown>>;
}

/** The URL of the next page from a Shopify `Link` header, or null on the last page. */
export function nextPageUrl(link: string | null): string | null {
  if (!link) return null;
  // Not split on commas: a page URL can itself contain them (fields=id,title).
  for (const m of link.matchAll(/<([^>]+)>\s*;\s*rel="?(\w+)"?/g)) if (m[2] === "next") return m[1];
  return null;
}

const MAX_ATTEMPTS = 4;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One page of a list endpoint plus the link to the next one. `pathOrUrl` is an API path ("products.json?limit=250"),
 * an admin path starting with "/" ("/admin/oauth/access_scopes.json"), or a next-page URL from a previous call.
 * Retries throttling (429) and server errors (5xx) with a pause; never sends the access token to another host.
 */
export async function shopifyFetchPage(store: ShopifyStore, pathOrUrl: string): Promise<{ json: Record<string, unknown>; next: string | null }> {
  const base = apiBase(store);
  const url = /^https?:\/\//.test(pathOrUrl) ? pathOrUrl : pathOrUrl.startsWith("/") ? `${base}${pathOrUrl}` : `${base}/admin/api/${API_VERSION}/${pathOrUrl}`;
  if (new URL(url).host !== new URL(base).host) throw new Error("Shopify sent a page link to another host, so it was not followed");
  const retryMs = Number(process.env.SHOPIFY_RETRY_MS ?? 1000);
  const label = new URL(url).pathname.replace(/^.*\/(?=[^/]+$)/, "");

  for (let attempt = 1; ; attempt++) {
    let res: Response | null = null;
    try {
      res = await fetch(url, { headers: { "X-Shopify-Access-Token": decrypt(store.accessToken), "Content-Type": "application/json" } });
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS) throw new Error(`Could not reach Shopify (${(err as Error).message})`);
    }
    if (res && res.ok) return { json: (await res.json()) as Record<string, unknown>, next: nextPageUrl(res.headers.get("link")) };
    if (res && res.status !== 429 && res.status < 500) throw new Error(`Shopify ${res.status} on ${label}`);
    if (attempt >= MAX_ATTEMPTS) throw new Error(`Shopify ${res?.status ?? "error"} on ${label} after ${attempt} tries`);
    const wait = Number(res?.headers.get("retry-after")) * 1000 || retryMs * 2 ** (attempt - 1);
    await sleep(wait);
  }
}

export interface GraphqlResult {
  data: Record<string, unknown>;
  /** Shopify's query-cost bucket after this call: how much room is left and how fast it refills (points per second) */
  available: number | null;
  restoreRate: number | null;
}

/**
 * One GraphQL Admin API call. Retries throttling and server errors with a pause; throws on any other error.
 * Used for things the REST API cannot list in bulk (a product's metafields).
 */
export async function shopifyGraphql(store: ShopifyStore, query: string, variables: Record<string, unknown> = {}): Promise<GraphqlResult> {
  const retryMs = Number(process.env.SHOPIFY_RETRY_MS ?? 1000);
  for (let attempt = 1; ; attempt++) {
    let res: Response | null = null;
    try {
      res = await fetch(`${apiBase(store)}/admin/api/${API_VERSION}/graphql.json`, {
        method: "POST",
        headers: { "X-Shopify-Access-Token": decrypt(store.accessToken), "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
      });
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS) throw new Error(`Could not reach Shopify (${(err as Error).message})`);
    }
    if (res && res.ok) {
      const json = (await res.json()) as { data?: Record<string, unknown>; errors?: { message: string; extensions?: { code?: string } }[]; extensions?: { cost?: { throttleStatus?: { currentlyAvailable?: number; restoreRate?: number } } } };
      const throttled = json.errors?.some((e) => e.extensions?.code === "THROTTLED");
      if (!throttled) {
        if (json.errors?.length || !json.data) throw new Error(`Shopify GraphQL: ${json.errors?.[0]?.message ?? "no data"}`);
        const t = json.extensions?.cost?.throttleStatus;
        return { data: json.data, available: t?.currentlyAvailable ?? null, restoreRate: t?.restoreRate ?? null };
      }
    } else if (res && res.status !== 429 && res.status < 500) {
      throw new Error(`Shopify ${res.status} on graphql.json`);
    }
    if (attempt >= MAX_ATTEMPTS) throw new Error(`Shopify throttled or failed on graphql.json after ${attempt} tries`);
    await sleep(Number(res?.headers.get("retry-after")) * 1000 || retryMs * 2 ** attempt);
  }
}

/** Idempotently stores an order + its contact. Returns the stored order id. */
export async function upsertOrder(store: ShopifyStore, o: ShopifyOrderPayload) {
  const workspace = await getWorkspace();
  // The customer's number can be in several places (Shopify keeps it on the order, the address or the customer).
  const phone = normalizePhone(o.shipping_address?.phone ?? o.phone ?? o.customer?.phone ?? o.billing_address?.phone ?? o.customer?.default_address?.phone);
  const name =
    [o.customer?.first_name, o.customer?.last_name].filter(Boolean).join(" ") || o.shipping_address?.name || o.billing_address?.name || null;
  const email = o.customer?.email ?? o.email ?? o.contact_email ?? null;

  const contact = phone
    ? await db.contact.upsert({
        where: { workspaceId_phone: { workspaceId: workspace.id, phone } },
        update: { name: name ?? undefined, email: o.customer?.email ?? undefined, shopifyCustomerId: o.customer ? String(o.customer.id) : undefined },
        create: {
          workspaceId: workspace.id,
          phone,
          name,
          email: o.customer?.email ?? null,
          shopifyCustomerId: o.customer ? String(o.customer.id) : null,
        },
      })
    : null;

  const isCOD = (o.payment_gateway_names ?? []).some((g) => COD_PATTERN.test(g));
  const items: OrderItem[] = (o.line_items ?? []).map((i) => ({ title: i.title, qty: i.quantity, price: i.price }));

  const existing = await db.order.findUnique({
    where: { storeId_shopifyId: { storeId: store.id, shopifyId: String(o.id) } },
  });

  const data = {
    contactId: contact?.id ?? null,
    orderNumber: o.name,
    total: o.total_price,
    currency: o.currency,
    itemsJson: JSON.stringify(items),
    addressJson: JSON.stringify(o.shipping_address ?? {}),
    isCOD,
    fulfillment: o.fulfillment_status ?? "UNFULFILLED",
    financial: o.financial_status ?? "pending",
    // Shown as Shopify shows them (read-only): when it was placed, who it is for, tags, where the parcel is.
    ...(o.created_at ? { orderedAt: new Date(o.created_at) } : {}),
    customerName: name ?? "",
    customerEmail: email ?? "",
    customerPhone: phone ?? "",
    tags: o.tags ?? "",
    deliveryStatus: deliveryStatusOf(o),
  };

  const order = existing
    ? await db.order.update({ where: { id: existing.id }, data })
    : await db.order.create({
        data: { ...data, storeId: store.id, shopifyId: String(o.id), codStatus: isCOD ? "PENDING" : "N/A" },
      });

  return { order, isNew: !existing, hasContact: Boolean(contact) };
}

/** Best-effort write-back so the Shopify admin reflects the customer's COD reply. */
export async function tagOrder(storeId: string, shopifyId: string, tag: string, note?: string) {
  const store = await db.shopifyStore.findUnique({ where: { id: storeId } });
  if (!store) return;
  const current = (await shopifyFetch(store, `orders/${shopifyId}.json?fields=id,tags,note`)) as {
    order: { tags: string; note: string | null };
  };
  const tags = new Set(current.order.tags.split(",").map((t) => t.trim()).filter(Boolean));
  tags.add(tag);
  await shopifyFetch(store, `orders/${shopifyId}.json`, {
    method: "PUT",
    body: JSON.stringify({
      order: {
        id: Number(shopifyId),
        tags: [...tags].join(", "),
        ...(note ? { note: [current.order.note, note].filter(Boolean).join("\n") } : {}),
      },
    }),
  });
}

export async function cancelShopifyOrder(storeId: string, shopifyId: string) {
  const store = await db.shopifyStore.findUnique({ where: { id: storeId } });
  if (!store) return;
  await shopifyFetch(store, `orders/${shopifyId}/cancel.json`, { method: "POST", body: "{}" });
}
