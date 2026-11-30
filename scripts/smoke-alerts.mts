/**
 * Smoke test for back-in-stock alerts, abandoned cart reminders and reorder reminders.
 * Runs on a THROWAWAY database (it refuses to run on any other):
 *
 *   DATABASE_URL=file:./smoke-alerts.db npx prisma db push
 *   DATABASE_URL=file:./smoke-alerts.db npx tsx scripts/smoke-alerts.mts
 */
import "dotenv/config";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

if (!process.env.DATABASE_URL?.includes("smoke-alerts")) throw new Error("Refusing to run: DATABASE_URL must point at a throwaway smoke-alerts database");

// A tiny stand-in for the store's API: its list of unfinished checkouts (or a refusal).
let checkouts: unknown[] = [];
let refuse = false;
const server = createServer((req, res) => {
  if (refuse) {
    res.writeHead(403).end("{}");
    return;
  }
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(req.url?.includes("checkouts.json") ? { checkouts } : {}));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
process.env.SHOPIFY_API_BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const { db } = await import("../src/lib/db");
const { encrypt } = await import("../src/lib/crypto");
const { getWorkspace } = await import("../src/lib/workspace");
const { primeStoreUrl } = await import("../src/lib/store-url");
const { NOTIFY_ME, notifyRestocked, watchProduct } = await import("../src/lib/restock");
const { sendAbandonedReminders } = await import("../src/lib/abandoned");
const { sendDueReorderReminders, dueReorderReminders } = await import("../src/lib/automations");

const checks: { name: string; ok: boolean }[] = [];
function check(name: string, ok: boolean) {
  checks.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
}
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function main() {
  const ws = await getWorkspace();
  primeStoreUrl("https://brasstown.example/");
  const store = await db.shopifyStore.create({ data: { workspaceId: ws.id, domain: "brasstown.myshopify.com", accessToken: encrypt("shpat_x") } });
  const person = async (phone: string, extra: Record<string, unknown> = {}) => {
    const contact = await db.contact.create({ data: { workspaceId: ws.id, phone, name: `Cust ${phone.slice(-2)}`, ...extra } });
    await db.conversation.create({ data: { contactId: contact.id } });
    return contact;
  };
  const queued = (source = "automation") => db.message.findMany({ where: { source, direction: "OUT" }, orderBy: { createdAt: "asc" } });

  // ---------- back in stock ----------
  check("the ways a customer asks to be told when it is back are understood", ["notify me", "please notify me when it is back", "let me know when it's back in stock", "tell me when available", "when will it be back in stock?", "inform me once restocked"].every((m) => NOTIFY_ME.test(m)) && !["how much is it", "is it in stock?", "i want to order", "notify the team"].some((m) => NOTIFY_ME.test(m)));
  const lamp = await db.product.create({ data: { storeId: store.id, shopifyId: "p1", title: "Brass Lamp – Traditional", handle: "brass-lamp", price: "500", inStock: false, tags: "Diwali, Lamps" } });
  const a = await person("919400000001");
  const b = await person("919400000002", { optedIn: false });
  await watchProduct(a.id, lamp.id);
  await watchProduct(a.id, lamp.id);
  await watchProduct(b.id, lamp.id);
  check("asking twice is remembered once", (await db.stockWatch.count({ where: { contactId: a.id } })) === 1);
  check("nothing is sent while the product is still sold out", (await notifyRestocked()) === 0);
  await db.product.update({ where: { id: lamp.id }, data: { inStock: true } });
  check("when it is available again, the customer who asked is told once (not someone who opted out)", (await notifyRestocked()) === 1);
  const told = await queued();
  check("the message names the product, links to it and offers the checkout", told.length === 1 && (told[0]?.body ?? "").includes("*Brass Lamp* is back in stock") && (told[0]?.body ?? "").includes("https://brasstown.example/products/brass-lamp") && (told[0]?.body ?? "").includes("checkout link"));
  check("nobody is told twice", (await notifyRestocked()) === 0 && (await queued()).length === 1);

  // ---------- abandoned carts ----------
  const automation = await db.automation.findUniqueOrThrow({ where: { workspaceId_key: { workspaceId: ws.id, key: "abandoned_cart" } } });
  check("the abandoned cart reminder exists, off by default, one hour after leaving", !automation.enabled && automation.delayMinutes === 60);
  await person("919400000010");
  await person("919400000011", { optedIn: false });
  const buyer = await person("919400000012");
  await db.order.create({ data: { storeId: store.id, shopifyId: "o1", orderNumber: "#1", total: "1", itemsJson: "[]", addressJson: "{}", contactId: buyer.id } });
  const cart = (id: number, phone: string | null, idleHours: number, extra: Record<string, unknown> = {}) => ({
    id,
    phone,
    abandoned_checkout_url: `https://brasstown.example/checkouts/c/${id}/recover`,
    created_at: new Date(Date.now() - (idleHours + 1) * HOUR - 1000).toISOString(),
    updated_at: new Date(Date.now() - idleHours * HOUR).toISOString(),
    line_items: [{ title: "Brass Lamp", quantity: 2 }],
    ...extra,
  });
  checkouts = [cart(1, "+919400000010", 3), cart(2, "+919400000011", 3), cart(3, "+919400000012", 0.1), cart(4, "+919499999999", 3), cart(5, "+919400000010", 0.2), cart(6, "+919400000010", 3, { completed_at: new Date().toISOString() })];
  check("while it is off nothing is sent", (await sendAbandonedReminders()) === 0);
  await db.automation.update({ where: { id: automation.id }, data: { enabled: true } });
  check("a reminder goes to the person who already chats with the shop and left a cart a few hours ago; not to someone who opted out, a stranger, a cart still fresh, or a finished checkout", (await sendAbandonedReminders()) === 1);
  const reminders = await queued();
  const mine = reminders.at(-1)?.body ?? "";
  check("it lists the cart and carries the customer's own recovery link", mine.includes("Brass Lamp × 2") && mine.includes("https://brasstown.example/checkouts/c/1/recover") && mine.includes("Hi Cust!"));
  check("the same cart is never reminded twice", (await sendAbandonedReminders()) === 0);
  checkouts = [cart(7, "+919400000012", 3)];
  check("someone who ordered since leaving the cart is not reminded", (await sendAbandonedReminders()) === 0);
  refuse = true;
  checkouts = [cart(8, "+919400000010", 3)];
  check("when the store refuses to list checkouts nothing breaks and nothing is sent", (await sendAbandonedReminders()) === 0);
  refuse = false;

  // ---------- reorder reminders ----------
  const reorder = await db.automation.findUniqueOrThrow({ where: { workspaceId_key: { workspaceId: ws.id, key: "reorder_reminder" } } });
  check("the reorder reminder exists, off by default, 30 days after the order", !reorder.enabled && reorder.delayMinutes === 30 * 1440);
  await db.product.create({ data: { storeId: store.id, shopifyId: "p2", title: "Camphor Tablets", handle: "camphor", price: "99", inStock: true, tags: "Pooja, refill" } });
  await db.product.create({ data: { storeId: store.id, shopifyId: "p3", title: "Brass Bell", handle: "brass-bell", price: "300", inStock: true, tags: "Bells" } });
  const c1 = await person("919400000020");
  const c2 = await person("919400000021");
  const c3 = await person("919400000022");
  const orderOf = (n: number, contactId: string, title: string, ageDays: number) =>
    db.order.create({ data: { storeId: store.id, shopifyId: `r${n}`, orderNumber: `#R${n}`, total: "1", itemsJson: JSON.stringify([{ title, qty: 1, price: "1" }]), addressJson: "{}", contactId, fulfillment: "fulfilled", createdAt: new Date(Date.now() - ageDays * DAY) } });
  const refillOrder = await orderOf(1, c1.id, "Camphor Tablets", 31);
  await orderOf(2, c2.id, "Brass Bell", 31);
  await orderOf(3, c3.id, "Camphor Tablets", 5);
  check("while it is off nothing is due", (await dueReorderReminders()).length === 0);
  await db.automation.update({ where: { id: reorder.id }, data: { enabled: true } });
  check("only an order with a refill product that is old enough is due (not a bell, not a fresh order)", (await dueReorderReminders()).map((o) => o.id).join() === refillOrder.id);
  check("one reminder is sent, linking to the refill product", (await sendDueReorderReminders()) === 1 && ((await queued()).at(-1)?.body ?? "").includes("https://brasstown.example/products/camphor"));
  check("nobody is reminded twice", (await sendDueReorderReminders()) === 0);

  console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} passed`);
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
