"use client";

import { useState } from "react";
import { Slate } from "@/components/ui/Slate";
import { sendJson, useApi } from "@/lib/use-api";

interface TurnView {
  id: string;
  message: string;
  outcome: string;
  reply: string | null;
  at: string;
  teamReply?: string;
}
interface Approved {
  id: string;
  question: string;
  answer: string;
  source: string;
  uses: number;
}
interface Data {
  analysis: {
    days: number;
    total: number;
    answered: number;
    handedOver: number;
    menuFallbacks: number;
    helped: number;
    confused: number;
    suggestions: TurnView[];
    unanswered: TurnView[];
    badReplies: TurnView[];
    topics: { word: string; count: number }[];
  };
  approved: Approved[];
}

type Source = "TEAM_REPLY" | "WRITTEN" | "CORRECTION";

const SOURCE_LABEL: Record<string, string> = { TEAM_REPLY: "from your team's reply", WRITTEN: "written by you", CORRECTION: "correction" };
const pct = (n: number, total: number) => (total ? `${Math.round((n / total) * 100)}%` : "-");

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="card card-pad">
      <p className="text-xs text-sub">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
      {hint && <p className="mt-1 text-xs text-sub">{hint}</p>}
    </div>
  );
}

/** A question with an editable answer. The team always reads and edits before anything is saved. */
function Teach({ turn, source, initial, cta, onDone }: { turn: TurnView; source: Source; initial: string; cta: string; onDone: () => void }) {
  const [question, setQuestion] = useState(turn.message);
  const [answer, setAnswer] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    const { ok, data } = await sendJson("/api/learning", "POST", { action: "save", question, answer, source, turnId: turn.id });
    setBusy(false);
    if (!ok) return setError(String(data.error ?? "Could not save"));
    onDone();
  }
  async function dismiss() {
    await sendJson("/api/learning", "POST", { action: "dismiss", turnId: turn.id });
    onDone();
  }

  return (
    <li className="card card-pad space-y-3">
      <p className="text-xs text-sub">{new Date(turn.at).toLocaleString()}</p>
      <label className="block text-sm">
        <span className="text-sub">When a customer asks something like</span>
        <input className="input mt-1" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={200} />
      </label>
      {turn.reply && (
        <p className="rounded-xl p-3 text-sm" style={{ background: "var(--amber-soft)" }}>
          The assistant said: {turn.reply}
        </p>
      )}
      <label className="block text-sm">
        <span className="text-sub">the assistant should answer</span>
        <textarea className="input mt-1 min-h-20" value={answer} onChange={(e) => setAnswer(e.target.value)} maxLength={600} />
      </label>
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button className="btn" data-variant="primary" onClick={save} disabled={busy}>
          {cta}
        </button>
        <button className="btn" onClick={dismiss} disabled={busy}>
          Not useful
        </button>
      </div>
    </li>
  );
}

export default function LearningPage() {
  const { data, reload } = useApi<Data>("/api/learning", 15000);
  const [edit, setEdit] = useState<{ id: string; question: string; answer: string } | null>(null);
  const [newQ, setNewQ] = useState("");
  const [newA, setNewA] = useState("");
  const [error, setError] = useState("");

  const a = data?.analysis;

  async function add() {
    const { ok, data: res } = await sendJson("/api/learning", "POST", { action: "save", question: newQ, answer: newA, source: "WRITTEN" });
    if (!ok) return setError(String(res.error ?? "Could not save"));
    setError("");
    setNewQ("");
    setNewA("");
    reload();
  }
  async function saveEdit() {
    if (!edit) return;
    const { ok, data: res } = await sendJson("/api/learning", "POST", { action: "edit", ...edit });
    if (!ok) return setError(String(res.error ?? "Could not save"));
    setError("");
    setEdit(null);
    reload();
  }
  async function remove(id: string) {
    if (!confirm("Forget this answer? The assistant will stop using it.")) return;
    await sendJson("/api/learning", "POST", { action: "delete", id });
    reload();
  }

  return (
    <div className="space-y-8">
      <Slate
        eyebrow="Make it smarter"
        title="Learning"
        lede="The assistant gets better when your team teaches it. It never learns from raw chats on its own: every answer below is read and approved by you first, then handed to the assistant as a fact the next time a customer asks something similar."
      />

      <section aria-label="How it is doing" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={`Questions in the last ${a?.days ?? 30} days`} value={a?.total ?? "-"} />
        <Stat label="Answered by the assistant" value={a ? pct(a.answered, a.total) : "-"} hint={a ? `${a.menuFallbacks} fell back to the menu` : undefined} />
        <Stat label="Handed to your team" value={a ? pct(a.handedOver, a.total) : "-"} hint="the main place to teach it" />
        <Stat label="Customer reaction" value={a ? `${a.helped} 👍 · ${a.confused} 👎` : "-"} hint="thanks vs. asking again or for a person" />
      </section>

      {a && a.topics.length > 0 && (
        <section aria-label="Common topics" className="card card-pad">
          <h2 className="text-lg font-semibold">What customers keep asking that it could not answer</h2>
          <p className="mt-2 flex flex-wrap gap-2 text-sm">
            {a.topics.map((t) => (
              <span key={t.word} className="tag" data-tone="warn">
                {t.word} · {t.count}
              </span>
            ))}
          </p>
        </section>
      )}

      <section aria-label="From your team's replies" className="space-y-3">
        <h2 className="text-lg font-semibold">Teach it from your replies {a ? `(${a.suggestions.length})` : ""}</h2>
        <p className="max-w-[70ch] text-sm text-sub">
          The assistant handed these chats to your team, and your team answered. Before approving, read it as if it will be sent to a different customer: remove names, addresses, order numbers and anything else about this one person.
        </p>
        <ul className="space-y-3">
          {a?.suggestions.map((s) => (
            <Teach key={s.id} turn={s} source="TEAM_REPLY" initial={s.teamReply ?? ""} cta="Approve this answer" onDone={reload} />
          ))}
          {a && a.suggestions.length === 0 && <li className="text-sm text-sub">Nothing to review right now.</li>}
        </ul>
      </section>

      <section aria-label="Unanswered" className="space-y-3">
        <h2 className="text-lg font-semibold">Questions nobody has answered yet {a ? `(${a.unanswered.length})` : ""}</h2>
        <ul className="space-y-3">
          {a?.unanswered.map((u) => (
            <Teach key={u.id} turn={u} source="WRITTEN" initial="" cta="Teach this answer" onDone={reload} />
          ))}
          {a && a.unanswered.length === 0 && <li className="text-sm text-sub">Every question has been answered.</li>}
        </ul>
      </section>

      <section aria-label="Replies that went badly" className="space-y-3">
        <h2 className="text-lg font-semibold">Replies customers reacted badly to {a ? `(${a.badReplies.length})` : ""}</h2>
        <ul className="space-y-3">
          {a?.badReplies.map((b) => (
            <Teach key={b.id} turn={b} source="CORRECTION" initial="" cta="Save the correct answer" onDone={reload} />
          ))}
          {a && a.badReplies.length === 0 && <li className="text-sm text-sub">None so far.</li>}
        </ul>
      </section>

      <section aria-label="Taught answers" className="space-y-3">
        <h2 className="text-lg font-semibold">What it has been taught {data ? `(${data.approved.length})` : ""}</h2>
        <div className="card card-pad space-y-3">
          <h3 className="text-sm font-semibold">Add an answer yourself</h3>
          <input className="input" placeholder="When a customer asks… (e.g. do you ship to Dubai?)" value={newQ} onChange={(e) => setNewQ(e.target.value)} maxLength={200} aria-label="Question" />
          <textarea className="input min-h-20" placeholder="the assistant should answer…" value={newA} onChange={(e) => setNewA(e.target.value)} maxLength={600} aria-label="Answer" />
          {error && (
            <p role="alert" className="text-sm">
              {error}
            </p>
          )}
          <button className="btn" data-variant="primary" onClick={add}>
            Add
          </button>
        </div>
        <ul className="space-y-3">
          {data?.approved.map((r) =>
            edit?.id === r.id ? (
              <li key={r.id} className="card card-pad space-y-3">
                <input className="input" value={edit.question} onChange={(e) => setEdit({ ...edit, question: e.target.value })} maxLength={200} aria-label="Question" />
                <textarea className="input min-h-20" value={edit.answer} onChange={(e) => setEdit({ ...edit, answer: e.target.value })} maxLength={600} aria-label="Answer" />
                <div className="flex gap-2">
                  <button className="btn" data-variant="primary" onClick={saveEdit}>
                    Save
                  </button>
                  <button className="btn" onClick={() => setEdit(null)}>
                    Cancel
                  </button>
                </div>
              </li>
            ) : (
              <li key={r.id} className="card card-pad">
                <p className="text-sm font-semibold">{r.question}</p>
                <p className="mt-1 text-sm">{r.answer}</p>
                <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-sub">
                  <span className="tag">{SOURCE_LABEL[r.source] ?? r.source}</span>
                  <span>
                    used {r.uses} time{r.uses === 1 ? "" : "s"}
                  </span>
                  <button className="underline" onClick={() => setEdit({ id: r.id, question: r.question, answer: r.answer })}>
                    Edit
                  </button>
                  <button className="underline" onClick={() => remove(r.id)}>
                    Forget
                  </button>
                </p>
              </li>
            ),
          )}
          {data && data.approved.length === 0 && <li className="text-sm text-sub">Nothing yet. Approve a suggestion above or add one.</li>}
        </ul>
      </section>
    </div>
  );
}
