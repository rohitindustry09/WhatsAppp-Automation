/**
 * Smoke test for the Shopify -> outbox path (no WhatsApp needed).
 * Start the app with SHOPIFY_WEBHOOK_SECRET=smoke-secret, then: npx tsx scripts/smoke.ts [baseUrl]
 */
import "dotenv/config";
import { createHmac } from "node:crypto";
import { db } from "../src/lib/db";
import { encrypt } from "../src/lib/crypto";
import { getWorkspace } from "../src/lib/workspace";

const BASE = process.argv[2] ?? "http://localhost:3100";
const SECRET = "smoke-secret";
const DOMAIN = "smoke-test.myshopify.com";

const checks: { name: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean) => checks.push({ name, ok });

function post(body: string, id: string, secret = SECRET, topic = "orders/create") {
  return fetch(`${BASE}/api/webhooks/shopify`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-shopify-hmac-sha256": createHmac("sha256", secret).update(body).digest("base64"),
      "x-shopify-webhook-id": id,
      "x-shopify-topic": topic,
      "x-shopify-shop-domain": DOMAIN,
    },
    body,
  });
}

async function main() {
  const ws = await getWorkspace();
  await db.shopifyStore.upsert({
    where: { workspaceId_domain: { workspaceId: ws.id, domain: DOMAIN } },
    update: {},
    create: { workspaceId: ws.id, domain: DOMAIN, accessToken: encrypt("shpat_smoke_token") },
  });

  const runId = Date.now();
  const order = {
    id: runId,
    name: `#S${runId % 10000}`,
    total_price: "1499.00",
    currency: "INR",
    payment_gateway_names: ["Cash on Delivery (COD)"],
    customer: { id: 1, first_name: "Asha", last_name: "Rao", email: "a@example.com" },
    line_items: [{ title: "Brass Diya", quantity: 2, price: "749.50" }],
    shipping_address: { name: "Asha Rao", address1: "12 MG Road", city: "Bengaluru", province: "KA", zip: "560001", country: "India", phone: "98765 43210" },
  };
  const body = JSON.stringify(order);

  check("bad signature is rejected (401)", (await post(body, `bad-${runId}`, "wrong")).status === 401);
  check("valid webhook accepted (200)", (await post(body, `ok-${runId}`)).status === 200);
  const dup = (await (await post(body, `ok-${runId}`)).json()) as { duplicate?: boolean };
  check("duplicate webhook id ignored", dup.duplicate === true);

  const stored = await db.order.findFirst({ where: { shopifyId: String(runId) }, include: { contact: true } });
  check("order stored as COD pending", stored?.isCOD === true && stored.codStatus === "PENDING");
  check("phone normalised to 919876543210", stored?.contact?.phone === "919876543210");

  const msgs = stored?.contactId
    ? await db.message.findMany({ where: { conversation: { contactId: stored.contactId }, direction: "OUT", createdAt: { gte: new Date(runId) } } })
    : [];
  check("2 messages queued (received + COD confirm)", msgs.length === 2);
  check("message includes address", msgs.some((m) => m.body?.includes("12 MG Road") && m.body.includes("Brass Diya")));

  // A re-delivery with a new webhook id must not message the customer twice.
  await post(body, `ok2-${runId}`);
  const again = await db.message.count({ where: { conversation: { contactId: stored?.contactId ?? "" }, direction: "OUT", createdAt: { gte: new Date(runId) } } });
  check("no double-send on re-delivery", again === 2);

  for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}`);
  process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
}

main().finally(() => db.$disconnect());
