/**
 * Safe sending for an unofficial WhatsApp link (ideas taken from the open-source OpenWA gateway, MIT licensed).
 *
 * Replying to people who wrote to us is never limited. What gets numbers restricted is the opposite: a new or quiet
 * number suddenly sending a lot, and messaging strangers. So only messages the shop starts itself (campaigns and automatic
 * notices) are paced:
 *   - a daily allowance that grows with the number's age (a small start, a bigger limit after a week),
 *   - a separate, much smaller daily allowance for "cold" messages to people who never wrote to us,
 *   - a pause after several sends in a row fail (the number may be flagged: keep trying and it gets worse).
 * A message over the allowance is not dropped: it is scheduled for the next morning.
 */
import { db } from "./db";

export interface PacingConfig {
  enabled: boolean;
  /** Messages the shop may start per day, by the number's age in days (the last value applies from then on) */
  warmup: number[];
  /** Messages to people who never wrote to us, by the number's age in days */
  cold: number[];
  breakerThreshold: number;
  breakerCooldownMs: number;
  typing: boolean;
  typingMaxMs: number;
}

const DEFAULT_WARMUP = [20, 40, 80, 160, 320, 640, 1000];
const DEFAULT_COLD = [5, 10, 20, 40, 60, 80, 100];
const MAX_CAP = 100_000;

/** "20,40,80" -> [20,40,80]; one bad entry makes the whole list fall back (a hole would silently change the ramp). */
function schedule(raw: string | undefined, fallback: number[]): number[] {
  if (!raw) return fallback;
  const parts = raw.split(",").map((p) => Number(p.trim()));
  return parts.length > 0 && parts.every((n) => Number.isFinite(n) && n >= 1 && n <= MAX_CAP) ? parts.map(Math.floor) : fallback;
}

const positive = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
};

export function pacingConfig(env: Record<string, string | undefined> = process.env): PacingConfig {
  return {
    enabled: env.SEND_PACING_ENABLED !== "false",
    warmup: schedule(env.SEND_PACING_WARMUP_SCHEDULE, DEFAULT_WARMUP),
    cold: schedule(env.SEND_PACING_COLD_DAILY_CAP, DEFAULT_COLD),
    breakerThreshold: positive(env.SEND_PACING_BREAKER_THRESHOLD, 5),
    breakerCooldownMs: positive(env.SEND_PACING_BREAKER_COOLDOWN_MS, 15 * 60_000),
    typing: env.SIMULATE_TYPING !== "false",
    typingMaxMs: positive(env.SIMULATE_TYPING_MAX_MS, 2500),
  };
}

/** The allowance for a number this many days old. */
export const allowanceFor = (list: number[], ageDays: number): number => list[Math.min(Math.max(ageDays, 0), list.length - 1)] ?? list[list.length - 1] ?? 1;

export interface PacingFacts {
  /** Started by the shop (a campaign or an automatic notice), not a reply */
  proactive: boolean;
  /** The person has never written to us */
  cold: boolean;
  sentToday: number;
  coldSentToday: number;
  ageDays: number;
}

export type PacingVerdict = { send: true } | { send: false; reason: "daily-cap" | "cold-cap"; retryAt: Date };

/** The next morning at 10:00 (local time): when a message over today's allowance goes out instead. */
export function tomorrowMorning(now: Date): Date {
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(10, 0, 0, 0);
  return next;
}

export function decide(facts: PacingFacts, cfg: PacingConfig, now: Date = new Date()): PacingVerdict {
  if (!cfg.enabled || !facts.proactive) return { send: true };
  if (facts.sentToday >= allowanceFor(cfg.warmup, facts.ageDays)) return { send: false, reason: "daily-cap", retryAt: tomorrowMorning(now) };
  if (facts.cold && facts.coldSentToday >= allowanceFor(cfg.cold, facts.ageDays)) return { send: false, reason: "cold-cap", retryAt: tomorrowMorning(now) };
  return { send: true };
}

/** How long to show "typing…" for a text before it is sent (a person needs a moment to write it). */
export function typingDelayMs(text: string, cfg: PacingConfig, random: () => number = Math.random): number {
  if (!cfg.typing) return 0;
  return Math.min(cfg.typingMaxMs, Math.round(400 + text.length * 20 + random() * 400));
}

/** Counts consecutive failed sends; open for a while once there are too many. */
export class FailureBreaker {
  private failures = 0;
  private openUntil = 0;
  constructor(private readonly cfg: Pick<PacingConfig, "breakerThreshold" | "breakerCooldownMs">) {}

  isOpen(now: number = Date.now()): boolean {
    return now < this.openUntil;
  }
  success(): void {
    this.failures = 0;
  }
  failure(now: number = Date.now()): void {
    this.failures += 1;
    if (this.failures >= this.cfg.breakerThreshold) {
      this.openUntil = now + this.cfg.breakerCooldownMs;
      this.failures = 0;
    }
  }
}

const SENT = ["SENT", "DELIVERED", "READ"];
const PROACTIVE_SOURCES = ["campaign", "automation"];

const startOfToday = (now: Date): Date => {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start;
};

/** What the database says about this message's sender and recipient, for {@link decide}. */
export async function pacingFacts(message: { source: string; conversationId: string }, now: Date = new Date()): Promise<PacingFacts> {
  const proactive = PROACTIVE_SOURCES.includes(message.source);
  if (!proactive) return { proactive, cold: false, sentToday: 0, coldSentToday: 0, ageDays: 0 };
  const today = startOfToday(now);
  const [heardFrom, sentToday, coldSentToday, first] = await Promise.all([
    db.message.count({ where: { conversationId: message.conversationId, direction: "IN" } }),
    db.message.count({ where: { direction: "OUT", source: { in: PROACTIVE_SOURCES }, status: { in: SENT }, createdAt: { gte: today } } }),
    db.message.count({ where: { direction: "OUT", source: { in: PROACTIVE_SOURCES }, status: { in: SENT }, createdAt: { gte: today }, conversation: { messages: { none: { direction: "IN" } } } } }),
    db.message.findFirst({ where: { direction: "OUT" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
  ]);
  const ageDays = first ? Math.floor((now.getTime() - first.createdAt.getTime()) / 86_400_000) : 0;
  return { proactive, cold: heardFrom === 0, sentToday, coldSentToday, ageDays };
}
