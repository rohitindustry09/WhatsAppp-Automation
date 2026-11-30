/**
 * "Start fresh after a quiet spell". A chat that has had no message for a set time is a new visit: the half-finished
 * checkout, what the bot remembered of the old talk and a hand-over to the team that nobody followed up are all left
 * behind, so a customer coming back is never answered from yesterday's conversation.
 *
 * Nothing is deleted from the chat itself (the team can still read it on the dashboard); only what the bot uses is
 * limited to the current visit.
 */
import { db } from "./db";

const KEY = "chat_fresh_after_minutes";
/** When the "refresh all chats now" button was last pressed: nothing the bot did before this moment is remembered. */
const MARKER_KEY = "chat_fresh_marker";
/** Default: three hours of silence. 0 turns the feature off. */
export const DEFAULT_FRESH_MINUTES = 180;
const MAX_FRESH_MINUTES = 60 * 24 * 14;
const LOOKBACK_MESSAGES = 80;

export async function getFreshAfterMinutes(): Promise<number> {
  const row = await db.setting.findUnique({ where: { key: KEY } });
  const n = Number(row?.value);
  return row && Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), MAX_FRESH_MINUTES) : DEFAULT_FRESH_MINUTES;
}

export async function setFreshAfterMinutes(minutes: number): Promise<number> {
  const value = Math.min(Math.max(Math.floor(Number.isFinite(minutes) ? minutes : DEFAULT_FRESH_MINUTES), 0), MAX_FRESH_MINUTES);
  await db.setting.upsert({ where: { key: KEY }, update: { value: String(value) }, create: { key: KEY, value: String(value) } });
  return value;
}

async function refreshMarker(): Promise<Date | null> {
  const row = await db.setting.findUnique({ where: { key: MARKER_KEY } });
  const at = row ? new Date(row.value) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/** The "refresh all chats now" button: every chat starts a new visit from this moment, and unfinished checkouts are dropped. */
export async function refreshAllChats(): Promise<number> {
  const value = new Date().toISOString();
  await db.setting.upsert({ where: { key: MARKER_KEY }, update: { value }, create: { key: MARKER_KEY, value } });
  const { count } = await db.checkoutDraft.deleteMany({});
  return count;
}

/** The first message of the visit that is going on now (null when nothing limits what the bot may remember). */
export async function sessionStart(conversationId: string): Promise<Date | null> {
  const marker = await refreshMarker();
  const limit = (await getFreshAfterMinutes()) * 60_000;
  if (limit === 0) return marker;
  const rows = await db.message.findMany({ where: { conversationId }, orderBy: { createdAt: "desc" }, take: LOOKBACK_MESSAGES, select: { createdAt: true } });
  let start: Date | null = null;
  let previous: Date | null = null;
  for (const row of rows) {
    if (previous && previous.getTime() - row.createdAt.getTime() > limit) break;
    start = row.createdAt;
    previous = row.createdAt;
  }
  return marker && (!start || start < marker) ? marker : start;
}

/** Is the message being handled the first one after a long silence? (The newest stored message is the one just received.) */
export async function startedFresh(conversationId: string): Promise<boolean> {
  const limit = (await getFreshAfterMinutes()) * 60_000;
  if (limit === 0) return false;
  const [newest, before] = await db.message.findMany({ where: { conversationId }, orderBy: { createdAt: "desc" }, take: 2, select: { createdAt: true } });
  return Boolean(newest && before && newest.createdAt.getTime() - before.createdAt.getTime() > limit);
}

/** Leaves the old visit behind: no half-finished checkout, and the bot answers again (a hand-over nobody picked up is over). */
export async function startFresh(conversationId: string): Promise<void> {
  await db.checkoutDraft.deleteMany({ where: { conversationId } });
  await db.conversation.update({ where: { id: conversationId }, data: { state: "BOT", botStep: null } });
}

/** Forgets checkouts nobody came back to (run now and then in the background). */
export async function dropStaleCheckouts(): Promise<number> {
  const minutes = await getFreshAfterMinutes();
  if (minutes === 0) return 0;
  const { count } = await db.checkoutDraft.deleteMany({ where: { updatedAt: { lt: new Date(Date.now() - minutes * 60_000) } } });
  return count;
}
