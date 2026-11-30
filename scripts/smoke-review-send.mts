/**
 * Smoke test for review requests to customers with delivered orders (any age): who counts, who is listed once,
 * what each person's message says, and that nobody is asked twice. Runs on a THROWAWAY database:
 *
 *   DATABASE_URL=file:./smoke-review-send.db npx prisma db push
 *   DATABASE_URL=file:./smoke-review-send.db npx tsx scripts/smoke-review-send.mts
 */
import "dotenv/config";

if (!process.env.DATABASE_URL?.includes("smoke-review-send")) throw new Error("Refusing to run: DATABASE_URL must point at a throwaway smoke-review-send database");
process.env.SMTP_HOST = "127.0.0.1";
process.env.SMTP_PORT = "1"; // nothing listens here: a send fails, and that must be recorded, not crash
process.env.SMTP_FROM = "Shop <shop@example.com>";

const { db } = await import("../src/lib/db");
const { encrypt } = await import("../src/lib/crypto");
const { getWorkspace } = await import("../src/lib/workspace");
const { primeStoreUrl } = await import("../src/lib/store-url");
const { findCandidates, sendReviewRequests } = await import("../src/lib/review-requests");
const { renderReview } = await import("../src/lib/review-template");
const { drainOneEmail, textToHtml } = await import("../src/lib/email");
const { setScope } = await import("../src/lib/automation-scope");

const checks: { name: string; ok: boolean }[] = [];
function check(name: string, ok: boolean) {
  checks.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
}
const DAY = 86_400_000;

async function main() {
  const ws = await getWorkspace();
  primeStoreUrl("https://brasstown.example/");
  const store = await db.shopifyStore.create({ data: { workspaceId: ws.id, domain: "brasstown.myshopify.com", accessToken: encrypt("shpat_x") } });
  await db.product.create({ data: { storeId: store.id, shopifyId: "p1", title: "Brass Lamp – Traditional Diya", handle: "brass-lamp", price: "500", inStock: true } });
  await db.product.create({ data: { storeId: store.id, shopifyId: "p2", title: "Brass Bell", handle: "brass-bell", price: "300", inStock: true } });

  const order = (n: number, ageDays: number, over: Record<string, unknown> = {}, items = [{ title: "Brass Lamp – Traditional Diya", qty: 1, price: "500" }]) =>
    db.order.create({
      data: { storeId: store.id, shopifyId: `o${n}`, orderNumber: `TB-${1000 + n}`, total: "500", itemsJson: JSON.stringify(items), addressJson: "{}", fulfillment: "fulfilled", financial: "paid", deliveryStatus: "delivered", orderedAt: new Date(Date.now() - ageDays * DAY), customerName: `Cust Number${n}`, customerPhone: `91981110000${n}`, customerEmail: `c${n}@example.com`, ...over },
    });

  await order(1, 400); // 1 year, delivered
  await order(2, 800, { customerEmail: "" }); // 2 years, no email
  await order(3, 1300, { customerPhone: "" }); // 3.5 years, no phone
  await order(4, 100, { customerPhone: "919811100001", customerName: "Cust Number1", customerEmail: "c1@example.com" }, [{ title: "Brass Bell", qty: 1, price: "300" }]); // the same person as order 1
  await order(5, 60, { deliveryStatus: "in_transit" }); // not delivered
  await order(6, 60, { deliveryStatus: "failure" }); // delivery failed
  await order(7, 60, { financial: "refunded" }); // refunded
  await order(8, 60, { codStatus: "CANCELLED" }); // cancelled
  await order(9, 200, { deliveryStatus: "" }); // shipped 200 days ago, no tracking news
  await order(10, 5, { deliveryStatus: "" }); // shipped 5 days ago, no news (too soon)
  await order(11, 60, { customerPhone: "", customerEmail: "", customerName: "" }); // nothing to reach them on
  await order(12, 60, { fulfillment: "UNFULFILLED" });

  const confirmed = await findCandidates({ mode: "confirmed", hideAsked: false });
  check("only delivered orders count, from customers who can be reached; refunded, cancelled, failed, in-transit and unshipped ones do not", confirmed.customers.map((c) => c.orders.map((o) => o.number).sort().join("+")).sort().join(" | ") === ["TB-1001+TB-1004", "TB-1002", "TB-1003"].sort().join(" | "));
  check("one customer with two delivered orders is one row, newest order first", confirmed.customers.find((c) => c.phone === "919811100001")?.orders[0]?.number === "TB-1004");
  check("an order with nothing to reach the customer on is counted, not listed", confirmed.ordersWithoutContact === 1);
  const wider = await findCandidates({ mode: "probable", hideAsked: false });
  check("the wider setting also counts orders shipped over 14 days ago with no problem reported (not one shipped 5 days ago, not a failed delivery)", wider.customers.some((c) => c.orders.some((o) => o.number === "TB-1009")) && !wider.customers.some((c) => c.orders.some((o) => o.number === "TB-1010")) && wider.customers.some((c) => c.orders.some((o) => o.number === "TB-1005")) && !wider.customers.some((c) => c.orders.some((o) => o.number === "TB-1006")));
  const old = await findCandidates({ mode: "confirmed", hideAsked: false, olderThanDays: 730 });
  check("it can be limited to orders from 2 years ago or more (1, 2, 3 or more years all work)", old.customers.map((c) => c.orders[0]?.number).sort().join() === "TB-1002,TB-1003" && (await findCandidates({ mode: "confirmed", hideAsked: false, olderThanDays: 365, newerThanDays: 730 })).customers.length === 1);
  check("it can be searched by name, phone, email, order or product", (await findCandidates({ mode: "confirmed", hideAsked: false, q: "Bell" })).customers.length === 1 && (await findCandidates({ mode: "confirmed", hideAsked: false, q: "98111 00002" })).customers.length === 1 && (await findCandidates({ mode: "confirmed", hideAsked: false, q: "c3@" })).customers.length === 1 && (await findCandidates({ mode: "confirmed", hideAsked: false, q: "nobody" })).customers.length === 0);

  check("a message is filled in for each person: name, product, order and review link", renderReview("Hi {{name}}, {{product}} ({{order_no}}) {{review_link}} {{store_name}}", { name: "Asha", fullName: "Asha Rao", products: ["Brass Lamp"], links: ["https://s.example/products/lamp#judgeme_product_reviews"], orderNo: "TB-1", storeName: "TheBrassTown" }) === "Hi Asha, Brass Lamp (TB-1) https://s.example/products/lamp#judgeme_product_reviews TheBrassTown");
  check("a product with no review page leaves no empty line behind", renderReview("Hi {{name}}\n\n{{review_links}}\n\nThanks", { name: "A", fullName: "A", products: [], links: [], orderNo: "", storeName: "S" }) === "Hi A\n\nThanks");

  // ---------- sending ----------
  const body = "Hi {{name}}! How is your {{product}}? {{review_link}}";
  const sent = await sendReviewRequests({ filters: { mode: "confirmed", hideAsked: false }, channels: ["whatsapp", "email"], whatsappBody: body, emailSubject: "About your {{product}}", emailBody: "Dear {{name}}, {{review_links}}", name: "Review test" });
  check("WhatsApp goes to everyone with a number (3 people, one of them for two orders), email to everyone with an email address", sent.whatsapp === 2 && sent.email === 2 && sent.skipped.noPhone === 1 && sent.skipped.noEmail === 1);
  const texts = (await db.message.findMany({ where: { source: "campaign" }, orderBy: { sendAfter: "asc" } })).map((m) => m.body ?? "");
  check("each WhatsApp message has the person's own name, product and review link, and they are spaced out", texts.some((t) => t.startsWith("Hi Cust! How is your Brass Lamp? https://brasstown.example/products/brass-lamp#judgeme_product_reviews")) && texts.length === 2);
  const spaced = (await db.message.findMany({ where: { source: "campaign" }, orderBy: { sendAfter: "asc" } })).map((m) => m.sendAfter.getTime());
  check("the sends are paced (several seconds apart, not all at once)", (spaced[1] ?? 0) - (spaced[0] ?? 0) >= 5_000);
  const mail = await db.emailJob.findMany({ orderBy: { sendAfter: "asc" } });
  check("each email has its own subject (that person's product) and body", mail.length === 2 && mail.some((m) => m.subject === "About your Brass Bell") && mail.some((m) => m.subject === "About your Brass Lamp") && mail.every((m) => m.body.startsWith("Dear Cust,")));
  check("the same customers are not asked again on the same channels", (await sendReviewRequests({ filters: { mode: "confirmed", hideAsked: false }, channels: ["whatsapp", "email"], whatsappBody: body, emailSubject: "x", emailBody: "y", name: "Again" })).skipped.alreadyAsked >= 3 && (await db.message.count({ where: { source: "campaign" } })) === 2);
  check("people already asked are hidden from the list by default", (await findCandidates({ mode: "confirmed", hideAsked: true })).customers.length === 0 && (await findCandidates({ mode: "confirmed", hideAsked: false })).customers.length === 3);

  // ---------- email delivery ----------
  const mailed = await drainOneEmail(new Date(Date.now() + 60_000));
  check("an email that cannot be sent is recorded as failed (with the reason), not lost or repeated", mailed && (await db.emailJob.count({ where: { status: "FAILED" } })) === 1);
  check("email text becomes a simple page with clickable links", textToHtml("Hi <b>\nhttps://x.example/a").includes('<a href="https://x.example/a">') && textToHtml("<script>").includes("&lt;script&gt;"));

  // ---------- test-number list ----------
  await setScope("listed", ["919811100002"]);
  await db.reviewInvite.deleteMany({});
  await db.message.deleteMany({ where: { source: "campaign" } });
  const limited = await sendReviewRequests({ filters: { mode: "confirmed", hideAsked: false }, channels: ["whatsapp"], whatsappBody: body, emailSubject: "", emailBody: "", name: "Limited" });
  check("while the automation is limited to a list of numbers, review requests go only to those numbers", limited.whatsapp === 1 && limited.skipped.notOnTestList === 1);

  console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} passed`);
  process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
