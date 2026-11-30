/**
 * Test chat: the dashboard's pretend customer talks to the real bot, and nothing reaches WhatsApp.
 * The worker's two loops are simulated by calling the same functions it calls.
 * Run against a throwaway database, never your real one:
 *   DATABASE_URL="file:./test.db" npx prisma db push --skip-generate
 *   DATABASE_URL="file:./test.db" npx tsx scripts/smoke-test-chat.ts
 */
import "dotenv/config";
import { db } from "../src/lib/db";
import { encrypt } from "../src/lib/crypto";
import { primeStoreUrl } from "../src/lib/store-url";
import { TEST_PHONE, notTestContact } from "../src/lib/test-contact";
import { getTestChatView, getTestContact, nextRealOutboxMessage, processPendingTestMessages, releaseDueTestReplies, resetTestChat, sendTestMessage, setImpersonation } from "../src/lib/test-chat";
import { getConversation } from "../src/lib/outbox";
import { getWorkspace } from "../src/lib/workspace";

if (!process.env.DATABASE_URL?.includes("test.db")) {
  console.error("Refusing to run: DATABASE_URL must point at a test.db file.");
  process.exit(2);
}

primeStoreUrl("https://www.thebrasstown.example");

const checks: { name: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean) => checks.push({ name, ok });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The tester says something; plays the worker until the bot has finished; returns what the page would show as new. */
async function chat(text: string): Promise<string[]> {
  const before = (await getTestChatView()).messages.length;
  await sendTestMessage(text);
  await processPendingTestMessages();
  for (let i = 0; i < 40; i++) {
    await releaseDueTestReplies();
    if (!(await getTestChatView()).busy) break;
    await wait(150);
  }
  return (await getTestChatView()).messages.slice(before + 1).map((m) => m.body ?? "");
}

const has = (msgs: string[], ...parts: string[]) => parts.every((p) => msgs.some((m) => m.includes(p)));

async function main() {
  const ws = await getWorkspace();
  const store = await db.shopifyStore.create({ data: { workspaceId: ws.id, domain: "brasstown-test.myshopify.com", accessToken: encrypt("shpat_made_up") } });
  await db.product.create({ data: { storeId: store.id, shopifyId: "p1", title: "Brass Diya Set", handle: "brass-diya-set", price: "749", inStock: true } });
  await db.product.create({ data: { storeId: store.id, shopifyId: "p2", title: "Temple Lamp", handle: "temple-lamp", price: "999", inStock: true } });

  // A REAL customer with a COD order and a queued real message, to prove the real paths are untouched.
  const real = await db.contact.create({ data: { workspaceId: ws.id, phone: "919811100001", name: "Real Customer" } });
  const realConversation = await getConversation(real.id);
  const order = await db.order.create({
    data: {
      storeId: store.id,
      contactId: real.id,
      shopifyId: "o1",
      orderNumber: "#1001",
      total: "749.00",
      isCOD: true,
      codStatus: "PENDING",
      itemsJson: JSON.stringify([{ title: "Brass Diya Set", qty: 1, price: "749" }]),
      addressJson: JSON.stringify({ address1: "12 MG Road", city: "Bengaluru" }),
    },
  });
  await db.message.create({ data: { conversationId: realConversation.id, direction: "OUT", body: "real message", source: "agent", sendAfter: new Date(Date.now() - 1000) } });

  // ---- the test customer is not a real contact ----
  const test = await getTestContact();
  check("the pretend customer's 'number' is not a phone number, and it is blocked", test.phone === TEST_PHONE && !/\d{6}/.test(test.phone) && test.blocked === true);
  const listed = await db.contact.findMany({ where: notTestContact });
  check("it is left out of the contacts list", listed.every((c) => c.phone !== TEST_PHONE) && listed.length === 1);

  // ---- talking to the real bot ----
  const hi = await chat("Hi");
  check("'Hi' gets your real greeting with all five options", has(hi, "Welcome to The Brasstown!", "Product Inquiry", "Price & Availability", "Bulk / Wholesale Order", "Custom Order", "Order Tracking"));
  check("the greeting shows the store's real website", has(hi, "🌐 https://www.thebrasstown.example"));

  // ---- it can never reach WhatsApp ----
  await sendTestMessage("2");
  await processPendingTestMessages();
  const queuedForTest = await db.message.count({ where: { direction: "OUT", status: "QUEUED", conversation: { contact: { phone: TEST_PHONE } } } });
  const nextReal = await nextRealOutboxMessage();
  check("test replies waiting in the queue exist, yet the real WhatsApp outbox does not see them", queuedForTest > 0 && (nextReal === null || nextReal.conversation.contact.phone !== TEST_PHONE));
  check("the real outbox still sees REAL customers' messages (the exclusion isn't breaking sending)", nextReal?.body === "real message");
  while ((await getTestChatView()).busy) {
    await releaseDueTestReplies();
    await wait(150);
  }

  // ---- replies arrive one by one, like typing ----
  await resetTestChat();
  await chat("Hi");
  await sendTestMessage("1");
  await processPendingTestMessages();
  const queued = await db.message.findMany({ where: { direction: "OUT", status: "QUEUED", conversation: { contact: { phone: TEST_PHONE } } }, orderBy: { sendAfter: "asc" } });
  const gaps = queued.slice(1).map((m, i) => m.sendAfter.getTime() - queued[i].sendAfter.getTime());
  check("the bot's messages are spaced a moment apart (shown one by one, not all at once)", queued.length >= 3 && gaps.every((g) => g >= 500));
  const firstWave = await releaseDueTestReplies();
  check("only the messages that are due are shown right away", firstWave < queued.length);
  await wait(queued.length * 750);
  await releaseDueTestReplies();
  const shown = (await getTestChatView()).messages.map((m) => m.body ?? "");
  check("they show in the right order: products first, the question last", shown.findIndex((m) => m.includes("Brass Diya Set")) < shown.findIndex((m) => m.includes("Which piece are you interested in?")));
  check("product links use the store's real website", has(shown, "https://www.thebrasstown.example/products/brass-diya-set"));

  // ---- the details flow and tags ----
  await chat("Do you have a bigger size?");
  const view = await getTestChatView();
  check("the customer's details are tagged for the team and the chat is handed over", view.tags.includes("product-inquiry") && view.state === "NEEDS_HUMAN");

  await chat("menu");
  await chat("4");
  await chat("[image]");
  check("a photo counts as the answer to 'custom order'", (await getTestChatView()).tags.includes("custom-order"));

  // ---- starting over ----
  await resetTestChat();
  const fresh = await getTestChatView();
  check("'start over' clears the chat, the tags and the bot's state", fresh.messages.length === 0 && fresh.tags.length === 0 && fresh.state === "BOT" && fresh.botStep === null);
  const stopped = await chat("Hi");
  await chat("STOP");
  await resetTestChat();
  check("'start over' also undoes STOP (the customer is subscribed again)", (await getTestContact()).optedIn === true && stopped.length > 0);

  // ---- pretending to be a real customer is read-only ----
  check("you can't pretend to be someone who doesn't exist, or the test customer itself", (await setImpersonation("does-not-exist")) === false && (await setImpersonation(test.id)) === false);
  check("a real customer with orders is offered in the 'pretend to be' list", (await getTestChatView()).customersWithOrders.some((c) => c.id === real.id));
  await setImpersonation(real.id);
  await chat("Hi");
  const tracking = await chat("5");
  check("option 5 shows the chosen customer's REAL order", has(tracking, "#1001", "Brass Diya Set", "12 MG Road"));
  await chat("menu");
  await chat("CONFIRM");
  const after = await db.order.findUniqueOrThrow({ where: { id: order.id } });
  check("typing CONFIRM in the test chat never changes the real customer's COD order", after.codStatus === "PENDING");
  check("the real customer's chat was never touched by the test", (await db.message.count({ where: { conversationId: realConversation.id } })) === 1);
  check("the view says who you're pretending to be", (await getTestChatView()).impersonating?.id === real.id);
  await setImpersonation(null);
  await resetTestChat();
  await chat("Hi");
  const brandNew = await chat("5");
  check("as a brand-new customer, option 5 finds no order and asks for the order number", has(brandNew, "couldn't find an order", "order number"));

  // ---- hidden from the real numbers ----
  const sent = await db.message.count({ where: { direction: "OUT", conversation: { contact: notTestContact } } });
  const inboxRows = await db.conversation.findMany({ where: { contact: notTestContact } });
  check("the real Inbox and the Overview numbers don't count the test chat", inboxRows.every((c) => c.id === realConversation.id) && sent === 1);
  const campaignPool = await db.contact.findMany({ where: { id: { in: [test.id, real.id] }, ...notTestContact } });
  check("a broadcast can't include the test customer", campaignPool.length === 1 && campaignPool[0].id === real.id);

  for (const k of checks) console.log(`${k.ok ? "PASS" : "FAIL"}  ${k.name}`);
  console.log(`\n${checks.filter((k) => k.ok).length}/${checks.length} passed`);
  process.exitCode = checks.every((k) => k.ok) ? 0 : 1;
}

main().finally(() => db.$disconnect());
