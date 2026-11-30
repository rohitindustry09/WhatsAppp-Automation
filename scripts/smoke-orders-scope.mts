/**
 * Smoke test for: the list of numbers the automation may talk to, orders saved as Shopify shows them (name, phone,
 * date, tags, delivery), the orders list (newest first, search), and order lookups that only ever show a customer
 * their own orders. Runs on a THROWAWAY database (it refuses to run on any other):
 *
 *   DATABASE_URL=file:./smoke-orders.db npx prisma db push
 *   DATABASE_URL=file:./smoke-orders.db npx tsx scripts/smoke-orders-scope.mts
 */
import "dotenv/config";

if (!process.env.DATABASE_URL?.includes("smoke-orders")) throw new Error("Refusing to run: DATABASE_URL must point at a throwaway smoke-orders database");

const { db } = await import("../src/lib/db");
const { encrypt } = await import("../src/lib/crypto");
const { getWorkspace } = await import("../src/lib/workspace");
const { getScope, isAutomated, setScope } = await import("../src/lib/automation-scope");
const { enqueueMessage } = await import("../src/lib/outbox");
const { upsertOrder } = await import("../src/lib/shopify");
const { buildTools } = await import("../src/lib/assistant-tools");
const { handleInbound } = await import("../src/lib/bot");
const { getConversation } = await import("../src/lib/outbox");
const { GET: ordersApi } = await import("../src/app/api/orders/route");

const checks: { name: string; ok: boolean }[] = [];
function check(name: string, ok: boolean) {
  checks.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
}

async function main() {
  const ws = await getWorkspace();
  const store = await db.shopifyStore.create({ data: { workspaceId: ws.id, domain: "brasstown.myshopify.com", accessToken: encrypt("shpat_x") } });

  // ---------- who the automation talks to ----------
  check("by default the automation talks to everyone", (await getScope()).mode === "all" && (await isAutomated("919811100001")));
  const saved = await setScope("listed", ["+91 98111 00001", "098111 00001", "not a number", "9822200002"]);
  check("a list is cleaned: numbers are normalised, the same person is kept once, and what is not a phone number is reported", saved.scope.numbers.join() === "919811100001,919822200002" && saved.rejected.join() === "not a number");
  check("a listed number is automated, whichever way it is written; anyone else is not", (await isAutomated("919811100001")) && (await isAutomated("9822200002")) && !(await isAutomated("919833300003")));
  check("the dashboard's Test chat is never limited", await isAutomated("test-customer"));

  const make = async (phone: string, name: string) => {
    const contact = await db.contact.create({ data: { workspaceId: ws.id, phone, name } });
    await getConversation(contact.id);
    return contact;
  };
  const insider = await make("919811100001", "Insider One");
  const outsider = await make("919833300003", "Outsider Three");

  check("an automatic message to a number that is not listed is not even queued", (await enqueueMessage({ contactId: outsider.id, body: "hi", source: "automation" })) === null && (await db.message.count({ where: { conversationId: (await getConversation(outsider.id)).id } })) === 0);
  check("…but a message typed by a person in the dashboard always goes", (await enqueueMessage({ contactId: outsider.id, body: "hello from the team", source: "agent" })) !== null);
  check("…and a listed number still gets automatic messages", (await enqueueMessage({ contactId: insider.id, body: "order update", source: "automation" })) !== null);

  const inbound = async (contact: typeof insider, text: string) => {
    const conversation = await getConversation(contact.id);
    await db.message.create({ data: { conversationId: conversation.id, direction: "IN", body: text, source: "customer", status: "READ" } });
    await handleInbound(contact, conversation, text);
    return db.message.count({ where: { conversationId: conversation.id, direction: "OUT", source: "bot" } });
  };
  check("a message from a number that is not listed gets no bot answer (it stays for a person)", (await inbound(outsider, "hi")) === 0);
  check("a message from a listed number is answered", (await inbound(insider, "hi")) > 0);

  // ---------- orders as Shopify shows them ----------
  await setScope("all", []);
  const payload = (id: number, name: string, over: Record<string, unknown> = {}) => ({
    id,
    name,
    total_price: "3219.00",
    currency: "INR",
    financial_status: "pending",
    fulfillment_status: null,
    payment_gateway_names: ["Cash on Delivery (COD)"],
    line_items: [{ title: "Brass Lamp", quantity: 1, price: "3219.00" }],
    shipping_address: { name: "Arghya Bag", city: "Pune", country: "India" },
    customer: { id: 900 + id, first_name: "Arghya", last_name: "Bag" },
    created_at: new Date(Date.now() - (2000 - id) * 3_600_000).toISOString(),
    tags: "COD, GoKwik",
    ...over,
  });
  const a = await upsertOrder(store, payload(1753, "TB-1753", { billing_address: { name: "Arghya Bag", phone: "+91 98111 00001" }, fulfillments: [{ shipment_status: "in_transit", tracking_number: "T1" }], fulfillment_status: "fulfilled" }));
  check("the customer's number is found wherever Shopify keeps it (here the billing address), with name, tags, date and delivery status", a.order.customerPhone === "919811100001" && a.order.customerName === "Arghya Bag" && a.order.tags === "COD, GoKwik" && a.order.deliveryStatus === "in_transit" && a.order.orderedAt instanceof Date && a.hasContact);
  const b = await upsertOrder(store, payload(1752, "TB-1752", { customer: { id: 5, first_name: "Raj", last_name: "K", default_address: { phone: "9822200002" } }, shipping_address: { name: "Raj K", city: "Delhi" }, fulfillments: [{ tracking_number: "T2" }], fulfillment_status: "fulfilled" }));
  check("a number on the customer's saved address counts too; a tracking number alone is 'tracking added'", b.order.customerPhone === "919822200002" && b.order.deliveryStatus === "tracking_added");
  const c = await upsertOrder(store, payload(1751, "TB-1751", { shipping_address: { city: "Goa", country: "India" }, customer: null }));
  check("an order Shopify gives no customer details for is still saved (just without a name or number)", c.order.customerName === "" && c.order.customerPhone === "" && !c.hasContact);

  // ---------- the orders list ----------
  const list = async (query = "") => (await (await ordersApi(new Request(`http://x/api/orders${query}`))).json()) as { orders: { orderNumber: string }[]; matching: number; customerDataHidden: boolean };
  const all = await list();
  check("the list is newest first, by when the order was placed in Shopify", all.orders.map((o) => o.orderNumber).join() === "TB-1753,TB-1752,TB-1751");
  check("it can be searched by phone number, by name and by order number", (await list("?q=98111 00001")).orders[0]?.orderNumber === "TB-1753" && (await list("?q=Raj")).orders[0]?.orderNumber === "TB-1752" && (await list("?q=1751")).orders[0]?.orderNumber === "TB-1751");
  check("it can be filtered by fulfillment", (await list("?fulfillment=fulfilled")).matching === 2 && (await list("?fulfillment=unfulfilled")).matching === 1);

  // ---------- a customer only ever sees their own orders ----------
  const tools = buildTools(insider);
  const own = await tools.findOrder("TB-1753");
  check("a customer gets the order that carries their own number, asked by number in any form", own?.orderNumber === "TB-1753" && (await tools.findOrder("1753"))?.orderNumber === "TB-1753" && (await tools.findOrder("#1753"))?.orderNumber === "TB-1753");
  check("asking for someone else's order number gets nothing (their number is not on it)", (await tools.findOrder("1752")) === null && (await tools.findOrder("TB-1751")) === null);
  check("'my orders' lists only theirs", (await tools.myOrders()).map((o) => o.orderNumber).join() === "TB-1753");
  const stranger = buildTools(outsider);
  check("a number that is on no order sees none", (await stranger.myOrders()).length === 0 && (await stranger.findOrder("1753")) === null);

  console.log(`\n${checks.filter((x) => x.ok).length}/${checks.length} passed`);
  process.exitCode = checks.every((x) => x.ok) ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
