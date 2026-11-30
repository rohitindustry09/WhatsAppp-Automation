/**
 * How the assistant gets better without changing the model: it keeps a log of what it did, and the team turns the
 * gaps into approved answers that are handed to the model as facts next time.
 *
 * Nothing is learned automatically from raw chats. A suggestion only becomes knowledge after the team approves it
 * (usually by editing the wording), so a wrong, rude or private reply can never become "what the bot knows".
 */
import { db } from "./db";

const MAX_QUESTION_CHARS = 200;
const MAX_ANSWER_CHARS = 600;
const MAX_MATCHES = 3;
const MIN_WORD = 3;
const RATING_WINDOW_MS = 30 * 60_000;
const RATING_MAX_CHARS = 80;

const GOOD_SIGNS = /\b(thanks?|thank\s*you|thx|ty|shukriya|dhanyavad|dhanyawad|great|perfect|got\s*it|samajh\s*gaya|theek\s*hai|thik\s*hai|ok\s*thanks?)\b/i;
const BAD_SIGNS = /\b(not\s+what|wrong|useless|stupid|nonsense|samajh\s*nahi|nahi\s*samjha|galat|that'?s\s+not|didn'?t\s+answer|not\s+helpful|human|agent|real\s+person)\b/i;

/** Personal details must not become "knowledge": emails and long digit runs (phones, order and tracking numbers) are blanked. */
export function redact(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "…")
    .replace(/\+?\d[\d\s().-]{5,}\d/g, "…")
    .replace(/\s+/g, " ")
    .trim();
}

/** "Hi Priya, ..." / "Dear Mr Rao," at the start of a team reply is about one customer, not an answer for everyone. */
export const stripGreeting = (text: string): string => text.replace(/^\s*(?:hi|hello|hey|dear|namaste)\b[^,.!\n]{0,40}[,.!]\s*/i, "").trim();

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.filter((w) => w.length >= MIN_WORD) ?? [];
/** Crude stem so "returns", "returning" and "return" match, and a small typo in the ending still does. */
const stem = (w: string): string => w.replace(/(?:ing|ed|es|s)$/, "").slice(0, 4);

/** How well a customer's message matches an approved question: the share of the question's words found in the message. */
export function matchScore(message: string, question: string, ignore: ReadonlySet<string> = new Set()): number {
  const q = [...new Set(wordsOf(question).filter((w) => !ignore.has(w)).map(stem))];
  if (q.length === 0) return 0;
  const m = new Set(wordsOf(message).map(stem));
  const hits = q.filter((w) => m.has(w)).length;
  // One shared word is not enough unless the question itself is a single word.
  if (hits < Math.min(2, q.length)) return 0;
  return hits / q.length;
}

export interface LearnedHit {
  question: string;
  answer: string;
}

/** Approved answers that fit this message, best first. Used as facts by the assistant. */
export async function findLearned(message: string, ignore: ReadonlySet<string> = new Set()): Promise<LearnedHit[]> {
  const rows = await db.learnedAnswer.findMany({ where: { status: "APPROVED" }, orderBy: { updatedAt: "desc" }, take: 500 });
  const ranked = rows
    .map((r) => ({ r, score: matchScore(message, r.question, ignore) }))
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MATCHES);
  if (ranked.length) {
    await db.learnedAnswer.updateMany({ where: { id: { in: ranked.map((x) => x.r.id) } }, data: { uses: { increment: 1 } } }).catch(() => undefined);
  }
  return ranked.map((x) => ({ question: x.r.question, answer: x.r.answer }));
}

// ---------------------------------------------------------------------------------------------
// The log
// ---------------------------------------------------------------------------------------------

export type TurnOutcome = "reply" | "handoff" | "unsure" | "menu" | "safe";

/** Never throws: keeping a log must not stop a customer from getting an answer. */
export async function recordTurn(conversationId: string, message: string, outcome: TurnOutcome, reply?: string): Promise<void> {
  try {
    await db.assistantTurn.create({ data: { conversationId, message: message.slice(0, 500), outcome, reply: reply?.slice(0, 700) ?? null } });
  } catch {
    // see above
  }
}

/**
 * The customer's next message tells how the last reply landed: thanks means it helped; asking for a person, or
 * saying it was wrong, means it did not. Anything else says nothing.
 */
export async function rateLastTurn(conversationId: string, nextMessage: string): Promise<void> {
  try {
    const last = await db.assistantTurn.findFirst({ where: { conversationId }, orderBy: { createdAt: "desc" } });
    // Only a quick, short reaction says how the reply landed: "great, how much is the other one?" is a new question.
    if (!last || last.rating !== 0 || last.outcome !== "reply") return;
    if (Date.now() - last.createdAt.getTime() > RATING_WINDOW_MS || nextMessage.length > RATING_MAX_CHARS) return;
    const rating = BAD_SIGNS.test(nextMessage) ? -1 : GOOD_SIGNS.test(nextMessage) ? 1 : 0;
    if (rating !== 0) await db.assistantTurn.update({ where: { id: last.id }, data: { rating } });
  } catch {
    // see above
  }
}

// ---------------------------------------------------------------------------------------------
// The team's side: write, approve, dismiss
// ---------------------------------------------------------------------------------------------

export interface SaveInput {
  question: string;
  answer: string;
  source: "TEAM_REPLY" | "WRITTEN" | "CORRECTION";
  turnId?: string | null;
}

export function validateAnswer(question: string, answer: string): string | null {
  if (question.trim().length < 3) return "Write the question (at least 3 characters).";
  if (answer.trim().length < 3) return "Write the answer (at least 3 characters).";
  if (question.length > MAX_QUESTION_CHARS) return `The question is too long (max ${MAX_QUESTION_CHARS} characters).`;
  if (answer.length > MAX_ANSWER_CHARS) return `The answer is too long (max ${MAX_ANSWER_CHARS} characters).`;
  return null;
}

/** Saves an approved answer. One answer per conversation turn: approving the same turn again replaces it. */
export async function saveApproved(input: SaveInput) {
  const data = { question: input.question.trim(), answer: input.answer.trim(), status: "APPROVED", source: input.source };
  if (input.turnId) {
    return db.learnedAnswer.upsert({ where: { turnId: input.turnId }, update: data, create: { ...data, turnId: input.turnId } });
  }
  return db.learnedAnswer.create({ data });
}

export async function dismissSuggestion(turnId: string) {
  return db.learnedAnswer.upsert({
    where: { turnId },
    update: { status: "REJECTED" },
    create: { question: "(dismissed)", answer: "(dismissed)", status: "REJECTED", source: "TEAM_REPLY", turnId },
  });
}

// ---------------------------------------------------------------------------------------------
// Conversation analysis: what the Learning page shows
// ---------------------------------------------------------------------------------------------

export interface TurnView {
  id: string;
  message: string;
  outcome: string;
  reply: string | null;
  at: string;
}
export interface Suggestion extends TurnView {
  /** What your team answered the customer, with personal details removed */
  teamReply: string;
}
export interface Analysis {
  days: number;
  total: number;
  answered: number;
  handedOver: number;
  menuFallbacks: number;
  helped: number;
  confused: number;
  /** Customer questions the assistant could not answer and the team already replied to: one click to teach it */
  suggestions: Suggestion[];
  /** Questions nobody has answered yet */
  unanswered: TurnView[];
  /** Replies the customer reacted badly to */
  badReplies: TurnView[];
  /** Words that keep coming up in unanswered questions */
  topics: { word: string; count: number }[];
}

const TOPIC_IGNORE = new Set("the and for you your are with have this that what how can will please not but any about hai hain kya kitne mujhe mera meri aap hum yeh woh ka ki ke do does".split(" "));
const view = (t: { id: string; message: string; outcome: string; reply: string | null; createdAt: Date }): TurnView => ({
  id: t.id,
  message: redact(t.message),
  outcome: t.outcome,
  reply: t.reply,
  at: t.createdAt.toISOString(),
});

export async function analyze(days = 30): Promise<Analysis> {
  const since = new Date(Date.now() - days * 86_400_000);
  const turns = await db.assistantTurn.findMany({ where: { createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 2000 });
  const handled = await db.learnedAnswer.findMany({ where: { turnId: { in: turns.map((t) => t.id) } }, select: { turnId: true } });
  const done = new Set(handled.map((h) => h.turnId));

  const open = turns.filter((t) => (t.outcome === "handoff" || t.outcome === "unsure") && !done.has(t.id));
  const suggestions: Suggestion[] = [];
  const unanswered: TurnView[] = [];
  for (const t of open.slice(0, 60)) {
    const agent = await db.message.findFirst({
      where: { conversationId: t.conversationId, direction: "OUT", source: "agent", type: "text", body: { not: null }, createdAt: { gt: t.createdAt } },
      orderBy: { createdAt: "asc" },
    });
    if (agent?.body) suggestions.push({ ...view(t), teamReply: stripGreeting(redact(agent.body)).slice(0, MAX_ANSWER_CHARS) });
    else unanswered.push(view(t));
  }

  const counts = new Map<string, number>();
  for (const t of open) for (const w of new Set(wordsOf(t.message))) if (!TOPIC_IGNORE.has(w)) counts.set(w, (counts.get(w) ?? 0) + 1);

  return {
    days,
    total: turns.length,
    answered: turns.filter((t) => t.outcome === "reply").length,
    handedOver: turns.filter((t) => t.outcome === "handoff" || t.outcome === "unsure" || t.outcome === "safe").length,
    menuFallbacks: turns.filter((t) => t.outcome === "menu").length,
    helped: turns.filter((t) => t.rating === 1).length,
    confused: turns.filter((t) => t.rating === -1).length,
    suggestions: suggestions.slice(0, 20),
    unanswered: unanswered.slice(0, 20),
    badReplies: turns.filter((t) => t.rating === -1 && !done.has(t.id)).slice(0, 20).map(view),
    topics: [...counts.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([word, count]) => ({ word, count })),
  };
}
