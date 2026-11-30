/**
 * Walks the five-option menu: Product Inquiry, Price & Availability, Bulk / Wholesale, Custom, Order Tracking.
 * Every answer keeps the other options one tap away, details are captured and tagged, and nothing dead-ends.
 * Run against a throwaway database, never your real one:
 *   DATABASE_URL="file:./test.db" npx prisma db push --skip-generate
 *   DATABASE_URL="file:./test.db" npx tsx scripts/smoke-menu.ts
 */
import "dotenv/config";
import { db } from "../src/lib/db";
import { encrypt } from "../src/lib/crypto";
import { handleInbound } from "../src/lib/bot";
import { getConversation } from "../src/lib/outbox";
import { primeStoreUrl } from "../src/lib/store-url";
import { getWorkspace } from "../src/lib/workspace";

if (!process.env.DATABASE_URL?.includes("test.db")) {
  console.error("Refusing to run: DATABASE_URL must point at a test.db file.");
  process.exit(2);
}

const REAL_URL = "https://www.thebrasstown.example";
primeStoreUrl(REAL_URL); // the "real domain" Shopify would report; tests never call Shopify

const checks: { name: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean) => checks.push({ name, ok });

async function newContact(phone: string, name: string) {
  const ws = await getWorkspace();
  const contact = await db.contact.create({ data: { workspaceId: ws.id, phone, name } });
  await getConversation(contact.id);
  return contact.id;
}

/** The customer sends `text`; returns the bot's messages in the order they will be sent. */
async function say(contactId: string, text: string) {
  const contact = await db.contact.findUniqueOrThrow({ where: { id: contactId } });
  const conversation = await db.conversation.findFirstOrThrow({ where: { contactId } });
  const before = await db.message.count({ where: { conversationId: conversation.id } });
  await handleInbound(contact, conversation, text);
  const all = await db.message.findMany({ where: { conversationId: conversation.id }, orderBy: { sendAfter: "asc" } });
  const fresh = new Set((await db.message.findMany({ where: { conversationId: conversation.id }, orderBy: { createdAt: "asc" }, skip: before })).map((m) => m.id));
  return all.filter((m) => fresh.has(m.id)).map((m) => m.body ?? "");
}

const convoOf = (contactId: string) => db.conversation.findFirstOrThrow({ where: { contactId } });
const tagsOf = async (contactId: string) => (await db.contact.findUniqueOrThrow({ where: { id: contactId } })).tags;
const has = (msgs: string[], ...parts: string[]) => parts.every((p) => msgs.some((m) => m.includes(p)));
const lacks = (msgs: string[], part: string) => !msgs.some((m) => m.includes(part));
const ALL = ["Product Inquiry", "Price & Availability", "Bulk / Wholesale Order", "Custom Order", "Order Tracking"];

async function main() {
  const ws = await getWorkspace();
  const store = await db.shopifyStore.create({ data: { workspaceId: ws.id, domain: "web-horo.myshopify.com", accessToken: encrypt("shpat_test_token") } });
  await db.product.create({ data: { storeId: store.id, shopifyId: "p1", title: "Brass Diya Set", handle: "brass-diya-set", price: "749", inStock: true } });
  await db.product.create({ data: { storeId: store.id, shopifyId: "p2", title: "Antique Bell", handle: "antique-bell", price: "1249", inStock: false } });

  // ---- the greeting: your text, with the store's REAL domain ----
  const a = await newContact("919100000001", "Asha Rao");
  const hi = await say(a, "Hi");
  check("greeting is your welcome text", has(hi, "Welcome to The Brasstown!", "premium quality brass products", "Please let us know how we can help you:"));
  check("greeting lists all five options in order", ALL.every((o) => hi[0].includes(o)) && hi[0].indexOf("Product Inquiry") < hi[0].indexOf("Order Tracking"));
  check("greeting shows the store's REAL website, not the myshopify address", hi[0].includes(`🌐 ${REAL_URL}`) && lacks(hi, "myshopify"));
  check("the greeting ends with your 'get back to you' line", hi[0].includes("We'll get back to you shortly! 😊"));

  // ---- 1 Product Inquiry ----
  const one = await say(a, "1");
  check("1: shows in-stock pieces with price and a link on the real domain", has(one, "Brass Diya Set", "₹749", `${REAL_URL}/products/brass-diya-set`) && lacks(one, "Antique Bell") && lacks(one, "myshopify"));
  check("1: asks which piece, and offers the OTHER four options", has([one[one.length - 1]], "Which piece are you interested in?", "Price & Availability", "Order Tracking") && lacks([one[one.length - 1]], "1️⃣"));
  const inquiry = await say(a, "Do you have the brass diya in a bigger size?");
  check("1: the customer's reply is taken as their details, tagged, and handed to the team", has(inquiry, "Our team will share the details") && (await tagsOf(a)).includes("product-inquiry") && (await convoOf(a)).state === "NEEDS_HUMAN");
  check("1: while the team has it, ordinary messages get no bot reply", (await say(a, "hello?? anyone")).length === 0);
  check("'menu' brings the options back", has(await say(a, "menu"), "Welcome to The Brasstown!") && (await convoOf(a)).state === "BOT");

  // ---- 2 Price & Availability ----
  const two = await say(a, "2");
  check("2: price list shows price AND stock status for every piece", has(two, "Brass Diya Set – ₹749 ✅ In stock", "Antique Bell – ₹1249 ❌ Out of stock"));
  check("2: asks for the product name and offers the other options", has([two[two.length - 1]], "exact price & availability", "Product Inquiry", "Bulk / Wholesale Order") && lacks([two[two.length - 1]], "2️⃣"));
  await say(a, "Antique Bell");
  check("2: the reply is captured as a price query for the team", (await tagsOf(a)).includes("price-query") && (await convoOf(a)).state === "NEEDS_HUMAN");

  // ---- 3 Bulk / Wholesale ----
  await say(a, "menu");
  const three = await say(a, "3");
  check("3: asks for products, quantity and city", has(three, "Bulk and wholesale orders are welcome", "Quantity", "Your city"));
  await say(a, "100 diya sets for Mumbai");
  check("3: details tagged as a bulk lead and handed over", (await tagsOf(a)).includes("bulk-lead") && (await convoOf(a)).state === "NEEDS_HUMAN");

  // ---- 4 Custom order, including a photo as the answer ----
  await say(a, "menu");
  const four = await say(a, "4");
  check("4: asks what they want, engraving/design, quantity and timing", has(four, "custom pieces", "engraving or design", "Quantity and when you need it"));
  const photo = await say(a, "[image]");
  check("4: a reference PHOTO counts as the answer (tagged custom-order, handed over)", has(photo, "review your custom requirement") && (await tagsOf(a)).includes("custom-order") && (await convoOf(a)).state === "NEEDS_HUMAN");

  // ---- 5 Order Tracking ----
  const b = await newContact("919100000002", "Ravi Kumar");
  await say(b, "hi");
  const none = await say(b, "5");
  check("5 with no order: explains and asks for the order number (no dead end)", has(none, "couldn't find an order", "reply with your order number") && (await convoOf(b)).state === "BOT");
  await say(b, "#1001 placed last week");
  check("5: the order number is captured as order help for the team", (await tagsOf(b)).includes("order-help") && (await convoOf(b)).state === "NEEDS_HUMAN");

  await db.order.create({
    data: {
      storeId: store.id,
      contactId: b,
      shopifyId: "o1",
      orderNumber: "#1001",
      total: "749.00",
      itemsJson: JSON.stringify([{ title: "Brass Diya Set", qty: 1, price: "749" }]),
      addressJson: JSON.stringify({ address1: "12 MG Road", city: "Bengaluru" }),
    },
  });
  await say(b, "menu");
  const track = await say(b, "5");
  check("5 with an order: real status, items and address from the database", has([track[0]], "#1001", "Brass Diya Set", "12 MG Road") && has([track[track.length - 1]], "Product Inquiry", "Custom Order") && lacks([track[track.length - 1]], "5️⃣"));
  check("5: tells them they can send 5 again", has([track[track.length - 1]], "send 5 again"));

  // ---- menu behaviour ----
  const c = await newContact("919100000003", "Meera Shah");
  await say(c, "hi");
  const junk = await say(c, "banana");
  check("unrecognised text: short hint with all five options, not the whole greeting", has(junk, "didn't catch that", ...ALL) && lacks(junk, "Welcome to The Brasstown"));
  check("typing 'hello' in the menu shows the greeting again", has(await say(c, "hello"), "Welcome to The Brasstown!"));
  check("a lone photo with no question is ignored (left for the team)", (await say(c, "[image]")).length === 0);
  const person = await say(c, "agent");
  check("typing 'agent' reaches a person", has(person, "Connecting you") && (await convoOf(c)).state === "NEEDS_HUMAN");
  check("an agent actively chatting is never interrupted, even by 'menu'", await (async () => {
    await db.conversation.updateMany({ where: { contactId: c }, data: { state: "HUMAN" } });
    return (await say(c, "menu")).length === 0;
  })());

  // switching topic mid-way
  const d = await newContact("919100000004", "Dev Patel");
  await say(d, "hi");
  await say(d, "3");
  const switched = await say(d, "5");
  check("while being asked for details, picking another option switches to it", has(switched, "couldn't find an order") && (await convoOf(d)).botStep === "ASK:order");

  // ---- no store connected: no empty link ----
  primeStoreUrl(null);
  const e = await newContact("919100000005", "Neha Iyer");
  const noStore = await say(e, "hi");
  check("with no store connected the website line is dropped, not left empty", lacks(noStore, "🌐") && has(noStore, "Welcome to The Brasstown!"));
  primeStoreUrl(REAL_URL);

  for (const k of checks) console.log(`${k.ok ? "PASS" : "FAIL"}  ${k.name}`);
  console.log(`\n${checks.filter((k) => k.ok).length}/${checks.length} passed`);
  process.exitCode = checks.every((k) => k.ok) ? 0 : 1;
}

main().finally(() => db.$disconnect());
