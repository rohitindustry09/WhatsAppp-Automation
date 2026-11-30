/**
 * Switching stores: the most recently connected store is the one used for the website address, the catalogue and
 * syncing; older connections stay saved but unused; a wrong token never damages a working connection.
 * Uses made-up store addresses so nothing real is contacted. Run against a throwaway database only:
 *   DATABASE_URL="file:./test.db" npx prisma db push --skip-generate
 *   DATABASE_URL="file:./test.db" npx tsx scripts/smoke-store-switch.ts
 */
import "dotenv/config";
import { db } from "../src/lib/db";
import { encrypt } from "../src/lib/crypto";
import { getActiveStore } from "../src/lib/active-store";
import { handleInbound } from "../src/lib/bot";
import { getConversation } from "../src/lib/outbox";
import { getStoreUrl } from "../src/lib/store-url";
import { getWorkspace } from "../src/lib/workspace";

if (!process.env.DATABASE_URL?.includes("test.db")) {
  console.error("Refusing to run: DATABASE_URL must point at a test.db file.");
  process.exit(2);
}

const checks: { name: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean) => checks.push({ name, ok });

async function connect(domain: string) {
  const ws = await getWorkspace();
  // Same thing the Connect button does: upsert, with createdAt set to now.
  return db.shopifyStore.upsert({
    where: { workspaceId_domain: { workspaceId: ws.id, domain } },
    update: { accessToken: encrypt("shpat_made_up_token"), createdAt: new Date() },
    create: { workspaceId: ws.id, domain, accessToken: encrypt("shpat_made_up_token") },
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function say(contactId: string, text: string) {
  const contact = await db.contact.findUniqueOrThrow({ where: { id: contactId } });
  const conversation = await db.conversation.findFirstOrThrow({ where: { contactId } });
  const before = await db.message.count({ where: { conversationId: conversation.id } });
  await handleInbound(contact, conversation, text);
  const all = await db.message.findMany({ where: { conversationId: conversation.id }, orderBy: { sendAfter: "asc" } });
  const fresh = new Set((await db.message.findMany({ where: { conversationId: conversation.id }, orderBy: { createdAt: "asc" }, skip: before })).map((m) => m.id));
  return all.filter((m) => fresh.has(m.id)).map((m) => m.body ?? "");
}

async function main() {
  const ws = await getWorkspace();

  // Two made-up stores, the first connected earlier.
  const old = await connect("old-test-store.myshopify.com");
  await db.product.create({ data: { storeId: old.id, shopifyId: "o1", title: "OLD STORE LAMP", handle: "old-lamp", price: "100", inStock: true } });
  await wait(20);
  check("with one store, that store is the active one", (await getActiveStore())?.domain === "old-test-store.myshopify.com");

  const fresh = await connect("new-test-store.myshopify.com");
  await db.product.create({ data: { storeId: fresh.id, shopifyId: "n1", title: "NEW STORE BELL", handle: "new-bell", price: "200", inStock: true } });
  check("connecting a second store makes the NEWEST the active one", (await getActiveStore())?.domain === "new-test-store.myshopify.com");
  check("the older connection is still saved (nothing deleted)", (await db.shopifyStore.count()) === 2);

  // The website address follows the active store (Shopify is unreachable for made-up stores, so the connected address is used).
  const url = await getStoreUrl();
  check("the website address shown in chat is the NEW store's", url === "https://new-test-store.myshopify.com");

  const contact = await db.contact.create({ data: { workspaceId: ws.id, phone: "919800000001", name: "Asha Rao" } });
  await getConversation(contact.id);
  const hi = await say(contact.id, "hi");
  check("the greeting's website line uses the new store", hi[0].includes("https://new-test-store.myshopify.com") && !hi[0].includes("old-test-store"));

  const inquiry = await say(contact.id, "1");
  check("Product Inquiry offers only the NEW store's catalogue", inquiry.some((m) => m.includes("NEW STORE BELL")) && !inquiry.some((m) => m.includes("OLD STORE LAMP")));
  check("product links point at the new store", inquiry.some((m) => m.includes("https://new-test-store.myshopify.com/products/new-bell")));
  await say(contact.id, "menu");
  const price = await say(contact.id, "2");
  check("Price & Availability lists only the NEW store's products", price.some((m) => m.includes("NEW STORE BELL")) && !price.some((m) => m.includes("OLD STORE LAMP")));

  // Switching back: reconnect the old store.
  await wait(20);
  await connect("old-test-store.myshopify.com");
  check("reconnecting the older store makes it active again", (await getActiveStore())?.domain === "old-test-store.myshopify.com");
  check("...and the website address follows immediately, with no restart", (await getStoreUrl()) === "https://old-test-store.myshopify.com");
  check("still only two stores saved", (await db.shopifyStore.count()) === 2);

  // No store at all: no website line, no crash.
  await db.product.deleteMany();
  await db.shopifyStore.deleteMany();
  check("with no store connected there is no active store", (await getActiveStore()) === null && (await getStoreUrl()) === null);

  for (const k of checks) console.log(`${k.ok ? "PASS" : "FAIL"}  ${k.name}`);
  console.log(`\n${checks.filter((k) => k.ok).length}/${checks.length} passed`);
  process.exitCode = checks.every((k) => k.ok) ? 0 : 1;
}

main().finally(() => db.$disconnect());
