/**
 * Limits that keep a small local model from being swamped. It answers one message at a time, and each answer takes
 * several seconds on a CPU, so a flood would leave customers waiting minutes. Past a limit the menu bot answers
 * at once instead.
 */
const HOUR_MS = 60 * 60 * 1000;

const limits = {
  /** Assistant replies per customer per hour */
  perCustomer: Number(process.env.ASSISTANT_REPLIES_PER_HOUR ?? 40),
  /** Assistant replies per hour for everyone together */
  global: Number(process.env.ASSISTANT_GLOBAL_PER_HOUR ?? 200),
  /** Messages allowed to wait for the model; beyond this a new message gets the menu instead of a long wait */
  maxWaiting: Number(process.env.ASSISTANT_MAX_WAITING ?? 3),
};
const hits = new Map<string, number[]>();
let waiting = 0;

export function setAssistantLimits(next: Partial<typeof limits>): void {
  Object.assign(limits, next);
  hits.clear();
}

function allow(key: string, max: number, now: number): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < HOUR_MS);
  hits.set(key, recent);
  return recent.length < max;
}

/** True (and counted) when this customer, and the store overall, are still under this hour's limits. */
export function takeAssistantTurn(customerId: string, now = Date.now()): boolean {
  if (!allow(customerId, limits.perCustomer, now) || !allow("*all*", limits.global, now)) return false;
  hits.set(customerId, [...(hits.get(customerId) ?? []), now]);
  hits.set("*all*", [...(hits.get("*all*") ?? []), now]);
  return true;
}

/** Reserves a place in the model's queue; false when too many are already waiting. Pair with endAssistantCall(). */
export function beginAssistantCall(): boolean {
  if (waiting >= limits.maxWaiting) return false;
  waiting++;
  return true;
}

/** How many customers are waiting for (or being answered by) the model right now. */
export const assistantWaiting = (): number => waiting;

export function endAssistantCall(): void {
  waiting = Math.max(0, waiting - 1);
}
