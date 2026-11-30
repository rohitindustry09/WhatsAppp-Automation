/**
 * Smoke test for safe sending (daily allowance by number age, cold-contact allowance, failure pause, typing delay).
 * Runs on a THROWAWAY database (it refuses to run on any other):
 *
 *   DATABASE_URL=file:./smoke-pacing.db npx prisma db push
 *   DATABASE_URL=file:./smoke-pacing.db npx tsx scripts/smoke-pacing.mts
 */
import "dotenv/config";

if (!process.env.DATABASE_URL?.includes("smoke-pacing")) throw new Error("Refusing to run: DATABASE_URL must point at a throwaway smoke-pacing database");

const { db } = await import("../src/lib/db");
const { allowanceFor, decide, FailureBreaker, pacingConfig, pacingFacts, tomorrowMorning, typingDelayMs } = await import("../src/lib/send-pacing");
const { getWorkspace } = await import("../src/lib/workspace");

const checks: { name: string; ok: boolean }[] = [];
function check(name: string, ok: boolean) {
  checks.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
}

async function main() {
  const cfg = pacingConfig({});
  check("pacing is on by default, with a ramp from 20 a day and a smaller allowance for strangers", cfg.enabled && cfg.warmup[0] === 20 && cfg.cold[0] === 5);
  check("a bad schedule falls back to the default as a whole (a hole would silently change the ramp)", pacingConfig({ SEND_PACING_WARMUP_SCHEDULE: "20,abc,80" }).warmup[0] === 20 && pacingConfig({ SEND_PACING_WARMUP_SCHEDULE: "20,abc,80" }).warmup.length === 7 && pacingConfig({ SEND_PACING_WARMUP_SCHEDULE: "10,30" }).warmup.length === 2);
  check("it can be switched off", !pacingConfig({ SEND_PACING_ENABLED: "false" }).enabled);
  check("the allowance grows with the number's age and stays at the last value after the schedule ends", allowanceFor(cfg.warmup, 0) === 20 && allowanceFor(cfg.warmup, 3) === 160 && allowanceFor(cfg.warmup, 400) === 1000);

  const day1 = { proactive: true, cold: false, sentToday: 0, coldSentToday: 0, ageDays: 0 };
  check("a reply is never held back, however much was sent today", decide({ ...day1, proactive: false, sentToday: 9999 }, cfg).send);
  check("a notice under the daily allowance is sent", decide({ ...day1, sentToday: 19 }, cfg).send);
  const over = decide({ ...day1, sentToday: 20 }, cfg, new Date(2026, 10, 25, 15, 30));
  check("a notice over the daily allowance is held until 10:00 the next morning (not dropped)", !over.send && over.reason === "daily-cap" && over.retryAt.getTime() === new Date(2026, 10, 26, 10, 0).getTime());
  const cold = decide({ ...day1, cold: true, coldSentToday: 5 }, cfg);
  check("a message to someone who never wrote to us has its own, smaller allowance", !cold.send && cold.reason === "cold-cap" && decide({ ...day1, cold: false, coldSentToday: 5 }, cfg).send);
  check("an older number gets a bigger allowance", decide({ ...day1, ageDays: 30, sentToday: 500 }, cfg).send && !decide({ ...day1, ageDays: 30, sentToday: 1000 }, cfg).send);
  check("with pacing off nothing is held", decide({ ...day1, sentToday: 99999 }, pacingConfig({ SEND_PACING_ENABLED: "false" })).send);
  check("tomorrow morning is 10:00 on the next day", tomorrowMorning(new Date(2026, 11, 31, 23, 59)).getTime() === new Date(2027, 0, 1, 10, 0).getTime());

  check("typing is shown for a moment, longer for longer texts, never more than the maximum", typingDelayMs("ok", cfg, () => 0) === 440 && typingDelayMs("x".repeat(400), cfg, () => 1) === cfg.typingMaxMs && typingDelayMs("hi", pacingConfig({ SIMULATE_TYPING: "false" })) === 0);

  const breaker = new FailureBreaker({ breakerThreshold: 3, breakerCooldownMs: 1000 });
  breaker.failure(0);
  breaker.failure(0);
  breaker.success();
  breaker.failure(0);
  breaker.failure(0);
  check("failures that are not in a row do not stop sending", !breaker.isOpen(1));
  breaker.failure(0);
  check("several failures in a row pause sending, and sending resumes after the cooldown", breaker.isOpen(500) && !breaker.isOpen(1001));

  // The facts come from the real messages.
  const ws = await getWorkspace();
  const makeChat = async (phone: string, wrote: boolean) => {
    const contact = await db.contact.create({ data: { workspaceId: ws.id, phone } });
    const conversation = await db.conversation.create({ data: { contactId: contact.id } });
    if (wrote) await db.message.create({ data: { conversationId: conversation.id, direction: "IN", body: "hi", source: "customer", status: "READ" } });
    return conversation;
  };
  const talker = await makeChat("919100000001", true);
  const stranger = await makeChat("919100000002", false);
  const strangerTwo = await makeChat("919100000003", false);
  const out = (conversationId: string, source: string, status = "SENT") => db.message.create({ data: { conversationId, direction: "OUT", body: "x", source, status } });
  await out(talker.id, "automation");
  await out(stranger.id, "campaign");
  await out(strangerTwo.id, "automation", "FAILED");
  await out(talker.id, "bot");
  const facts = await pacingFacts({ source: "automation", conversationId: stranger.id });
  check("the day's count has only what the shop started and really sent (not replies, not failures)", facts.sentToday === 2 && facts.proactive);
  check("the cold count has only people who never wrote to us", facts.coldSentToday === 1 && facts.cold);
  check("a person who wrote to us is not cold", !(await pacingFacts({ source: "automation", conversationId: talker.id })).cold);
  check("a reply needs no counting at all", !(await pacingFacts({ source: "bot", conversationId: talker.id })).proactive);
  check("a brand new number counts as day 0", facts.ageDays === 0);
  await db.message.updateMany({ where: { conversationId: talker.id, source: "bot" }, data: { createdAt: new Date(Date.now() - 10 * 86_400_000) } });
  check("the number's age comes from its first message", (await pacingFacts({ source: "campaign", conversationId: stranger.id })).ageDays === 10);

  console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} passed`);
  process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
