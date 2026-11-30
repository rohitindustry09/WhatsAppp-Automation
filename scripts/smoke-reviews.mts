/**
 * Smoke test for the review request (asked a few days after an order, with the products' own review links).
 * Runs on a THROWAWAY database (it refuses to run on any other):
 *
 *   DATABASE_URL=file:./smoke-reviews.db npx prisma db push
 *   DATABASE_URL=file:./smoke-reviews.db npx tsx scripts/smoke-reviews.mts
 */
import "dotenv/config";

if (!process.env.DATABASE_URL?.includes("smoke-reviews")) throw new Error("Refusing to run: DATABASE_URL must point at a throwaway smoke-reviews database");

const { db } = await import("../src/lib/db");
const { encrypt } = await import("../src/lib/crypto");
const { getWorkspace } = await import("../src/lib/workspace");
const { primeStoreUrl } = await import("../src/lib/store-url");
const { dueReviewRequests, sendDueReviewRequests, REVIEW_KEY } = await import("../src/lib/automations");

const checks: { name: string; ok: boolean }[] = [];
function check(name: string, ok: boolean) {
  checks.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
}

const DAY = 86_400_000;

async function main() {
  const ws = await getWorkspace();
  primeStoreUrl("https://brasstown.example/");
  const automation = await db.automation.findUniqueOrThrow({ where: { workspaceId_key: { workspaceId: ws.id, key: REVIEW_KEY } } });
  check("the review request exists but is OFF until the owner turns it on, 7 days after the order", !automation.enabled && automation.delayMinutes === 7 * 1440 && automation.template.includes("{{review_links}}"));

  const store = await db.shopifyStore.create({ data: { workspaceId: ws.id, domain: "brasstown.myshopify.com", accessToken: encrypt("shpat_x") } });
  await db.product.create({ data: { storeId: store.id, shopifyId: "p1", title: "Brass Lamp", handle: "brass-lamp", price: "500", inStock: true } });
  await db.product.create({ data: { storeId: store.id, shopifyId: "p2", title: "Brass Bell", handle: "brass-bell", price: "300", inStock: true } });

  const person = async (phone: string, extra: { optedIn?: boolean } = {}) => {
    const contact = await db.contact.create({ data: { workspaceId: ws.id, phone, name: `Cust ${phone.slice(-2)}`, ...extra } });
    await db.conversation.create({ data: { contactId: contact.id } });
    return contact;
  };
  const order = async (n: number, contactId: string, over: Record<string, unknown> = {}, items = [{ title: "Brass Lamp", qty: 1, price: "500" }]) =>
    db.order.create({
      data: {
        storeId: store.id,
        shopifyId: `o${n}`,
        orderNumber: `#${1000 + n}`,
        total: "500",
        itemsJson: JSON.stringify(items),
        addressJson: "{}",
        contactId,
        fulfillment: "fulfilled",
        createdAt: new Date(Date.now() - 8 * DAY),
        ...over,
      },
    });

  const a = await person("919300000001");
  const b = await person("919300000002");
  const c = await person("919300000003");
  const d = await person("919300000004");
  const e = await person("919300000005", { optedIn: false });
  const f = await person("919300000006");
  const g = await person("919300000007");
  const due1 = await order(1, a.id, {}, [{ title: "Brass Lamp", qty: 1, price: "500" }, { title: "Brass Bell", qty: 2, price: "300" }]);
  await order(2, b.id, { createdAt: new Date(Date.now() - 3 * DAY) });
  await order(3, c.id, { createdAt: new Date(Date.now() - 40 * DAY) });
  await order(4, d.id, { fulfillment: "UNFULFILLED" });
  await order(5, e.id);
  await order(6, f.id, { codStatus: "CANCELLED" });
  const noPage = await order(7, g.id, {}, [{ title: "Something not in the catalogue", qty: 1, price: "1" }]);

  check("while it is off nothing is due", (await dueReviewRequests()).length === 0 && (await sendDueReviewRequests()) === 0);
  await db.automation.update({ where: { id: automation.id }, data: { enabled: true } });

  const due = await dueReviewRequests();
  check("only shipped orders in the right time window, from people who can be messaged and have not been cancelled, are due", due.map((o) => o.id).sort().join() === [due1.id, noPage.id].sort().join());

  check("one request is sent (the order whose products have no page to link to is skipped, not sent empty)", (await sendDueReviewRequests()) === 1);
  const messages = await db.message.findMany({ where: { source: "automation" } });
  const body = messages[0]?.body ?? "";
  check("it asks for a review of each product bought, linking to its page at the review box", messages.length === 1 && body.includes("https://brasstown.example/products/brass-lamp#judgeme_product_reviews") && body.includes("https://brasstown.example/products/brass-bell#judgeme_product_reviews"));
  check("it is addressed to the customer and goes out now (the days were already waited)", body.includes("Hi Cust!") && Math.abs((messages[0]?.sendAfter.getTime() ?? 0) - Date.now()) < 60_000);
  check("nobody is asked twice", (await sendDueReviewRequests()) === 0 && (await db.message.count({ where: { source: "automation" } })) === 1);
  check("the skipped order was not marked as asked, so it is asked once a page exists", (await db.automationLog.count({ where: { orderId: noPage.id } })) === 0);

  await db.product.create({ data: { storeId: store.id, shopifyId: "p3", title: "Something not in the catalogue", handle: "something", price: "1", inStock: true } });
  check("…and then it is sent", (await sendDueReviewRequests()) === 1);

  console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} passed`);
  process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
