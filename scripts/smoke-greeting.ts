/**
 * Tests the editable greeting. Run against a throwaway database, never your real one:
 *   DATABASE_URL="file:./test.db" npx prisma db push --skip-generate
 *   DATABASE_URL="file:./test.db" npx tsx scripts/smoke-greeting.ts seed
 *   DATABASE_URL="file:./test.db" npx tsx scripts/smoke-greeting.ts run
 */
import "dotenv/config";
import { db } from "../src/lib/db";
import { handleInbound } from "../src/lib/bot";
import { GREETING_KEY } from "../src/lib/automation-defaults";
import { getConversation } from "../src/lib/outbox";
import { getWorkspace } from "../src/lib/workspace";

if (!process.env.DATABASE_URL?.includes("test.db")) {
  console.error("Refusing to run: DATABASE_URL must point at a test.db file.");
  process.exit(2);
}

const checks: { name: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean) => checks.push({ name, ok });

async function newContact(phone: string, name: string) {
  const ws = await getWorkspace();
  const contact = await db.contact.create({ data: { workspaceId: ws.id, phone, name } });
  await getConversation(contact.id);
  return contact.id;
}

async function say(contactId: string, text: string) {
  const contact = await db.contact.findUniqueOrThrow({ where: { id: contactId } });
  const conversation = await db.conversation.findFirstOrThrow({ where: { contactId } });
  const before = await db.message.count({ where: { conversationId: conversation.id } });
  await handleInbound(contact, conversation, text);
  const fresh = await db.message.findMany({ where: { conversationId: conversation.id }, orderBy: { createdAt: "asc" }, skip: before });
  return fresh.map((m) => m.body ?? "").join("\n");
}

async function greeting() {
  const ws = await getWorkspace();
  return db.automation.findUniqueOrThrow({ where: { workspaceId_key: { workspaceId: ws.id, key: GREETING_KEY } }, include: { _count: { select: { logs: true } } } });
}

async function seed() {
  // Simulates a workspace created before the greeting existed.
  const ws = await getWorkspace();
  await db.automation.deleteMany({ where: { workspaceId: ws.id, key: GREETING_KEY } });
  console.log("seeded: workspace without a greeting automation");
}

async function run() {
  const restored = await greeting();
  check("existing workspace gets the greeting automation added", restored.enabled === true);

  const a = await newContact("919000000001", "Asha Rao");
  const reply1 = await say(a, "hi");
  check("default greeting is sent with the menu options", reply1.includes("Welcome to The Brasstown!") && ["Product Inquiry","Price & Availability","Bulk / Wholesale Order","Custom Order","Order Tracking"].every((o) => reply1.includes(o)));
  check("sending it is counted", (await greeting())._count.logs === 1);

  await db.automation.update({ where: { id: restored.id }, data: { template: "Namaste {{name}}! Welcome to {{store_name}}.\n1 Track\n2 Browse\n3 Human" } });
  const b = await newContact("919000000002", "Ravi Kumar");
  const reply2 = await say(b, "hello");
  check("edited text and variables are used", reply2.startsWith("Namaste Ravi! Welcome to The Brass Town."));

  await db.automation.update({ where: { id: restored.id }, data: { enabled: false } });
  const c = await newContact("919000000003", "Meera Shah");
  const reply3 = await say(c, "hello");
  const convo3 = await db.conversation.findFirstOrThrow({ where: { contactId: c } });
  check("switched off: no reply is sent", reply3 === "");
  check("switched off: message stays unread for an agent", convo3.botStep === null);

  const stop = await say(c, "STOP");
  check("STOP still works while the greeting is off", stop.includes("unsubscribed"));

  await db.automation.update({ where: { id: restored.id }, data: { enabled: true } });
  const d = await newContact("919000000004", "Dev Patel");
  await say(d, "hi");
  const track = await say(d, "5");
  check("option 5 (order tracking) still answers after the greeting", track.includes("couldn't find an order"));
  // Option 1 with no orders already hands the chat to a human, so option 3 gets its own customer.
  const e = await newContact("919000000005", "Neha Iyer");
  await say(e, "hi");
  const human = await say(e, "agent");
  check("typing agent still hands off to a human", human.includes("Connecting you"));

  for (const k of checks) console.log(`${k.ok ? "PASS" : "FAIL"}  ${k.name}`);
  process.exitCode = checks.every((k) => k.ok) ? 0 : 1;
}

(process.argv[2] === "seed" ? seed() : run()).finally(() => db.$disconnect());
