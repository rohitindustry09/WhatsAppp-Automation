/** Exercises the chatbot against the DB created by scripts/smoke.ts. Run: npx tsx scripts/smoke-bot.ts */
import "dotenv/config";
import { db } from "../src/lib/db";
import { handleInbound } from "../src/lib/bot";

const checks: { name: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean) => checks.push({ name, ok });

async function say(contactId: string, text: string) {
  const contact = await db.contact.findUniqueOrThrow({ where: { id: contactId } });
  const conversation = await db.conversation.findFirstOrThrow({ where: { contactId } });
  const before = await db.message.count({ where: { conversationId: conversation.id } });
  await handleInbound(contact, conversation, text);
  const fresh = await db.message.findMany({ where: { conversationId: conversation.id }, orderBy: { createdAt: "asc" }, skip: before });
  return fresh.map((m) => m.body ?? "").join("\n");
}

async function main() {
  const contact = await db.contact.findFirstOrThrow({ where: { phone: "919876543210" } });

  const menu = await say(contact.id, "hi");
  check("greeting shows menu with options", menu.includes("Track my order") && menu.includes("Talk to a human"));

  const track = await say(contact.id, "1");
  check("track order finds order by phone", track.includes("Brass Diya") && track.includes("12 MG Road"));

  const confirm = await say(contact.id, "CONFIRM");
  const order = await db.order.findFirstOrThrow({ where: { contactId: contact.id }, orderBy: { createdAt: "desc" } });
  check("CONFIRM reply marks COD confirmed", order.codStatus === "CONFIRMED" && confirm.includes("confirmed"));

  const human = await say(contact.id, "3");
  const convo = await db.conversation.findFirstOrThrow({ where: { contactId: contact.id } });
  check("option 3 hands off to human", convo.state === "NEEDS_HUMAN" && human.includes("Connecting"));

  const silent = await say(contact.id, "hello?");
  check("bot stays quiet while human owns the chat", silent === "");

  const stop = await say(contact.id, "STOP");
  const after = await db.contact.findUniqueOrThrow({ where: { id: contact.id } });
  check("STOP opts the contact out", after.optedIn === false && stop.includes("unsubscribed"));

  for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}`);
  process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
}

main().finally(() => db.$disconnect());
