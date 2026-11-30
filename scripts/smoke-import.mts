/**
 * Smoke test for the Shopify import: every product and every order, page by page, against a fake Shopify.
 * Runs on a THROWAWAY database (it refuses to run on any other):
 *
 *   DATABASE_URL=file:./smoke-import.db npx prisma db push
 *   DATABASE_URL=file:./smoke-import.db npx tsx scripts/smoke-import.mts
 */
import "dotenv/config";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

if (!process.env.DATABASE_URL?.includes("smoke-import")) throw new Error("Refusing to run: DATABASE_URL must point at a throwaway smoke-import database");
process.env.SHOPIFY_RETRY_MS = "5"; // keep the retry test fast

const { db } = await import("../src/lib/db");
const { encrypt } = await import("../src/lib/crypto");
const { getWorkspace } = await import("../src/lib/workspace");
const { nextPageUrl } = await import("../src/lib/shopify");
const { runImport, startImport, getImportProgress } = await import("../src/lib/shopify-import");

const checks: { name: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean) => checks.push({ name, ok });

// ---------- a fake Shopify ----------
interface FakeProduct { id: number; updated_at: string; title: string; handle: string; variants: { price: string; inventory_quantity: number }[]; image: { src: string } | null; body_html?: string; product_type?: string; vendor?: string; tags?: string }
interface FakeOrder { id: number; name: string; updated_at: string; [k: string]: unknown }

const OLD = "2024-01-01T00:00:00Z";
const products: FakeProduct[] = Array.from({ length: 620 }, (_, i) => ({
  id: 1000 + i,
  updated_at: OLD,
  title: `Brass Item ${i}`,
  handle: `brass-item-${i}`,
  variants: [{ id: 50000 + i, title: "Default Title", price: `${500 + i}.00`, inventory_quantity: i % 10 === 0 ? 0 : 5 }],
  image: { src: `https://cdn.example/${i}.jpg` },
  ...(i === 0 ? { body_html: "<p>Solid <b>brass</b> &amp; handcrafted.<br>Weighs 1.2 kg.</p>", product_type: "Idol", vendor: "Brass Town", tags: "diwali, gift" } : {}),
}));
const orders: FakeOrder[] = Array.from({ length: 530 }, (_, i) => ({
  id: 9000 + i,
  name: `#${1000 + i}`,
  updated_at: OLD,
  total_price: "1499.00",
  currency: "INR",
  financial_status: "paid",
  fulfillment_status: null,
  payment_gateway_names: i % 3 === 0 ? ["Cash on Delivery (COD)"] : ["Razorpay"],
  line_items: [{ title: "Brass Diya", quantity: 1, price: "1499.00" }],
  shipping_address: { name: `Customer ${i % 100}`, phone: `98765${String(10000 + (i % 100))}` },
  customer: { id: 5000 + (i % 100), first_name: "Cust", last_name: String(i % 100) },
}));

let scopes = ["read_products", "read_orders", "read_all_orders"];
const requests: string[] = [];
let failOrdersPage2 = false;
/** Products archived at Shopify: only a status=archived request lists them */
let archivedIds: number[] = [];

function page<T>(res: ServerResponse, req: IncomingMessage, all: T[], path: string, key: string, base: string) {
  const url = new URL(req.url ?? "", base);
  const limit = Math.min(250, Number(url.searchParams.get("limit") ?? 50));
  const at = Number(url.searchParams.get("page_info") ?? 0); // the "cursor" is just the offset
  const min = url.searchParams.get("updated_at_min");
  const matching = min ? all.filter((r) => (r as unknown as FakeOrder).updated_at >= min) : all;
  const rows = matching.slice(at, at + limit);
  // Like Shopify, the next link carries the filter along.
  const keep = min ? `&updated_at_min=${encodeURIComponent(min)}` : "";
  const links: string[] = [];
  if (at > 0) links.push(`<${base}${path}?limit=${limit}&page_info=${Math.max(0, at - limit)}${keep}>; rel="previous"`);
  if (at + limit < matching.length) links.push(`<${base}${path}?limit=${limit}&page_info=${at + limit}${keep}>; rel="next"`);
  res.writeHead(200, { "content-type": "application/json", ...(links.length ? { link: links.join(", ") } : {}) });
  res.end(JSON.stringify({ [key]: rows }));
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "", "http://x");
  requests.push(req.url ?? "");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const path = url.pathname;
  if (path.endsWith("/shop.json")) return void res.writeHead(200).end(JSON.stringify({ shop: {} }));
  if (path.endsWith("/oauth/access_scopes.json")) return void res.writeHead(200).end(JSON.stringify({ access_scopes: scopes.map((handle) => ({ handle })) }));
  if (path.endsWith("/products/count.json")) return void res.writeHead(200).end(JSON.stringify({ count: products.length }));
  if (path.endsWith("/orders/count.json")) return void res.writeHead(200).end(JSON.stringify({ count: orders.length }));
  if (path.endsWith("/graphql.json")) {
    const node = (namespace: string, key: string, type: string, value: string, name?: string) => ({ namespace, key, type, value, definition: name ? { name } : null });
    const nodes = [
      {
        id: "gid://shopify/Product/1000",
        metafields: {
          nodes: [
            node("custom", "height", "dimension", JSON.stringify({ value: 7, unit: "INCHES" }), "Height"),
            node("custom", "weight", "weight", JSON.stringify({ value: 1.2, unit: "KILOGRAMS" }), "Weight"),
            node("custom", "material", "single_line_text_field", "Pure brass"),
            node("custom", "care", "rich_text_field", JSON.stringify({ type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: "Wipe with a dry cloth." }] }] }), "Care instructions"),
            node("custom", "is_handmade", "boolean", "true", "Handmade"),
            node("custom", "related", "list.product_reference", JSON.stringify(["gid://shopify/Product/1"])),
            node("custom", "linked", "product_reference", "gid://shopify/Product/2"),
            node("reviews", "rating", "rating", "{\"value\":\"4.5\"}"),
            node("global", "title_tag", "single_line_text_field", "SEO title"),
          ],
        },
      },
      { id: "gid://shopify/Product/1001", metafields: { nodes: [] } },
    ];
    return void res.writeHead(200).end(JSON.stringify({ data: { products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } }, extensions: { cost: { throttleStatus: { currentlyAvailable: 900, restoreRate: 50 } } } }));
  }
  if (path.endsWith("/custom_collections.json")) return void res.writeHead(200).end(JSON.stringify({ custom_collections: [{ id: 1, title: "Brass Items", handle: "brass-items" }] }));
  if (path.endsWith("/smart_collections.json")) return void res.writeHead(200).end(JSON.stringify({ smart_collections: [{ id: 2, title: "Sale", handle: "sale" }] }));
  if (path.endsWith("/collections/1/products.json")) return void res.writeHead(200).end(JSON.stringify({ products: products.slice(0, 3).map((p) => ({ id: p.id })) }));
  if (path.endsWith("/collections/2/products.json")) return void res.writeHead(200).end(JSON.stringify({ products: products.slice(0, 1).map((p) => ({ id: p.id })) }));
  if (path.endsWith("/products.json") && url.searchParams.get("status") === "archived") return void res.writeHead(200).end(JSON.stringify({ products: archivedIds.map((id) => ({ id })) }));
  if (path.endsWith("/products.json") && url.searchParams.get("status") === "draft") return void res.writeHead(200).end(JSON.stringify({ products: [] }));
  if (path.endsWith("/products.json")) return page(res, req, products, path, "products", base);
  if (path.endsWith("/orders.json")) {
    if (failOrdersPage2 && url.searchParams.get("page_info") === "250") return void res.writeHead(500).end("{}");
    return page(res, req, orders, path, "orders", base);
  }
  res.writeHead(404).end("{}");
});
await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
const port = (server.address() as AddressInfo).port;
process.env.SHOPIFY_API_BASE = `http://127.0.0.1:${port}`;

async function main() {
  // ---------- paging header ----------
  check("nextPageUrl finds rel=next among several links", nextPageUrl('<https://a/x?page_info=1>; rel="previous", <https://a/x?page_info=3>; rel="next"') === "https://a/x?page_info=3");
  check("nextPageUrl is null on the last page", nextPageUrl('<https://a/x?page_info=1>; rel="previous"') === null);
  check("nextPageUrl is null with no header", nextPageUrl(null) === null);

  const ws = await getWorkspace();
  // Start clean, so the script can be run again on the same throwaway database.
  await db.order.deleteMany({});
  await db.product.deleteMany({});
  await db.collection.deleteMany({});
  await db.contact.deleteMany({});
  await db.shopifyStore.deleteMany({});
  const store = await db.shopifyStore.create({ data: { workspaceId: ws.id, domain: "smoke-import.myshopify.com", accessToken: encrypt("shpat_smoke_token") } });

  // ---------- full import: everything, not just the first page ----------
  const full = await runImport(store, "full");
  check("full import finishes", full.state === "done");
  check("ALL 620 products imported (not just the first 250)", (await db.product.count({ where: { storeId: store.id } })) === 620);
  check("ALL 530 orders imported (not just the first 250)", (await db.order.count({ where: { storeId: store.id } })) === 530);
  check("progress reports the totals", full.products === 620 && full.orders === 530);
  check("the totals to expect are known up front (for a progress bar)", full.productsTotal === 620 && full.ordersTotal === 530);
  check("products read over 3 pages", requests.filter((r) => r.includes("/products.json") && !r.includes("/collections/")).length === 3);
  check("orders read over 3 pages", requests.filter((r) => r.includes("/orders.json")).length === 3);
  check("a full import has no date limit on orders", requests.filter((r) => r.includes("/orders.json")).every((r) => !r.includes("created_at_min") && !r.includes("updated_at_min")));
  const sold = await db.product.findFirst({ where: { storeId: store.id, handle: "brass-item-10" } });
  check("a product with no stock is stored as out of stock", sold?.inStock === false);
  check("price and image are stored", sold?.price === "510.00" && sold.imageUrl === "https://cdn.example/10.jpg");
  check("order contacts created (100 distinct numbers)", (await db.contact.count({ where: { workspaceId: ws.id } })) === 100);
  check("COD orders are flagged", (await db.order.count({ where: { storeId: store.id, isCOD: true } })) === 177);
  check("lastSyncAt is set", (await db.shopifyStore.findUniqueOrThrow({ where: { id: store.id } })).lastSyncAt !== null);
  check("no warning when the token can read all orders", full.warnings.length === 0);
  const first = await db.product.findFirstOrThrow({ where: { storeId: store.id, shopifyId: "1000" } });
  check("a product's description is kept as plain text (no HTML), one paragraph or list item per line", first.description === "Solid brass & handcrafted.\nWeighs 1.2 kg.");
  check("its type, brand and tags are kept", first.productType === "Idol" && first.vendor === "Brass Town" && first.tags === "diwali, gift");
  check("product page details (metafields) are kept as readable lines", first.specs === "Height: 7 inches\nWeight: 1.2 kg\nMaterial: Pure brass\nCare instructions: Wipe with a dry cloth.\nHandmade: Yes");
  check("references, review-app and SEO metafields are left out", !first.specs.includes("gid:") && !first.specs.includes("SEO") && !first.specs.includes("Rating") && !first.specs.includes("Related"));
  check("a product with no metafields has none", (await db.product.findFirstOrThrow({ where: { storeId: store.id, shopifyId: "1001" } })).specs === "");
  check("each product keeps its purchasable options (id, title, price, stock, and how many can be bought when the store limits it) for checkout links", first.variants === JSON.stringify([{ id: "50000", title: "Default Title", price: "500.00", inStock: false, qty: null }]));
  check("its collections are kept (custom and smart ones)", first.collections === "|Brass Items|Sale|");
  check("a product in one collection has just that one", (await db.product.findFirstOrThrow({ where: { storeId: store.id, shopifyId: "1002" } })).collections === "|Brass Items|");
  check("a product in no collection has none", (await db.product.findFirstOrThrow({ where: { storeId: store.id, shopifyId: "1010" } })).collections === "");
  check("the collections themselves are stored", (await db.collection.count({ where: { storeId: store.id } })) === 2);

  // ---------- safe to re-run ----------
  await runImport(store, "full");
  check("re-running does not duplicate products or orders", (await db.product.count()) === 620 && (await db.order.count()) === 530);

  // ---------- products deleted at Shopify disappear after a full import ----------
  products.splice(0, 5);
  const afterRemoval = await runImport(store, "full");
  check("products removed at Shopify are removed locally", (await db.product.count()) === 615 && afterRemoval.removed === 5);

  // ---------- recent changes only ----------
  const fresh = new Date().toISOString();
  products[0].title = "Renamed Brass Item";
  (products[0] as unknown as FakeOrder).updated_at = fresh;
  orders.push({ ...orders[0], id: 99999, name: "#9999", updated_at: fresh });
  archivedIds = [1600];
  requests.length = 0;
  const changes = await runImport(await db.shopifyStore.findUniqueOrThrow({ where: { id: store.id } }), "changes");
  check("changes sync finishes", changes.state === "done");
  check("changes sync asks only for what changed", requests.filter((r) => r.includes("/orders.json") || (r.includes("/products.json") && !r.includes("/collections/"))).every((r) => r.includes("updated_at_min")));
  check("changes sync picks up the new order", (await db.order.count()) === 531 && Boolean(await db.order.findFirst({ where: { orderNumber: "#9999" } })));
  check("changes sync updates the renamed product", Boolean(await db.product.findFirst({ where: { title: "Renamed Brass Item" } })));
  check("changes sync drops a product that was archived at Shopify, and nothing else", (await db.product.count()) === 614 && !(await db.product.findFirst({ where: { shopifyId: "1600" } })));
  archivedIds = [];

  // ---------- a Shopify error part-way: reported, nothing deleted, not marked as synced ----------
  const before = (await db.shopifyStore.findUniqueOrThrow({ where: { id: store.id } })).lastSyncAt?.getTime();
  products.splice(0, 3);
  failOrdersPage2 = true;
  const failed = await runImport(store, "full");
  check("a Shopify error is reported, not thrown", failed.state === "failed" && Boolean(failed.error));
  check("a failed import deletes nothing", (await db.product.count()) >= 614);
  check("a failed import does not move lastSyncAt", (await db.shopifyStore.findUniqueOrThrow({ where: { id: store.id } })).lastSyncAt?.getTime() === before);
  failOrdersPage2 = false;

  // ---------- one import at a time ----------
  const started = startImport(store, "full");
  let second = "";
  try {
    startImport(store, "full");
  } catch (e) {
    second = (e as Error).message;
  }
  check("a second import while one runs is refused", /already/i.test(second));
  check("progress shows running", started.state === "running" && getImportProgress().state === "running");
  while (getImportProgress().state === "running") await new Promise((r) => setTimeout(r, 25));
  check("the background import finishes", getImportProgress().state === "done");

  // ---------- a token that cannot read old orders is warned about ----------
  scopes = ["read_products", "read_orders"];
  const limited = await runImport(store, "full");
  check("warns when the token lacks read_all_orders (only 60 days would import)", limited.warnings.some((w) => w.includes("read_all_orders")));

  for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}`);
  process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    server.close();
    await db.$disconnect();
  });
