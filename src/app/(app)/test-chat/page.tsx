"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { rich } from "@/components/ui/Rich";
import { Slate } from "@/components/ui/Slate";
import { sendJson, useApi } from "@/lib/use-api";

interface Message {
  id: string;
  direction: "IN" | "OUT";
  body: string | null;
  mediaUrl: string | null;
  createdAt: string;
}
interface View {
  messages: Message[];
  busy: boolean;
  state: string;
  botStep: string | null;
  tags: string[];
  impersonating: { id: string; name: string | null; phone: string } | null;
  customersWithOrders: { id: string; name: string | null; phone: string; orders: number }[];
  turns: { message: string; outcome: string }[];
  setup: {
    workerRunning: boolean;
    greetingOn: boolean;
    aiOn: boolean;
    modelReady: boolean;
    aiError: string | null;
    storeDomain: string | null;
    storeUrl: string | null;
  };
}

const QUICK_REPLIES = ["Hi", "1", "2", "3", "4", "5", "menu", "agent", "STOP"];

const STEP_LABEL = (step: string | null): string => {
  if (!step) return "new chat, nothing asked yet";
  if (step === "MENU") return "showing the menu";
  if (step.startsWith("ASK:")) return `waiting for the customer's details (${step.slice(4)})`;
  return step;
};

const STATE_TAG: Record<string, { tone: string | undefined; label: string }> = {
  BOT: { tone: "good", label: "bot is handling it" },
  NEEDS_HUMAN: { tone: "warn", label: "waiting for your team" },
  HUMAN: { tone: "info", label: "a person is chatting" },
  RESOLVED: { tone: undefined, label: "resolved" },
};

export default function TestChatPage() {
  const { data, reload } = useApi<View>("/api/test-chat", 1000);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const count = data?.messages.length ?? 0;
  const busy = data?.busy ?? false;
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [count, busy]);

  async function send(text: string) {
    if (!text.trim() || sending) return;
    setSending(true);
    setProblem("");
    const { ok, data: res } = await sendJson("/api/test-chat", "POST", { text });
    if (!ok) setProblem(String(res.error ?? "Could not send"));
    setSending(false);
    reload();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const text = draft;
    setDraft("");
    await send(text);
  }

  /** The whole chat as plain text, with everything needed to tell what went wrong, ready to paste to Claude. */
  function transcript(): string {
    if (!data) return "";
    const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const lines = [
      `TEST CHAT (copied ${new Date().toLocaleString()})`,
      `Store: ${setup?.storeDomain ?? "none"} | AI assistant: ${setup?.aiOn ? (setup.modelReady ? "on, local model" : "on, model missing") : "off"} | Chat state: ${data.state}${data.botStep ? ` (${data.botStep})` : ""}`,
      data.impersonating ? `Pretending to be: ${data.impersonating.name ?? data.impersonating.phone}` : "",
      setup?.aiError ? `AI problem: ${setup.aiError}` : "",
      "",
      ...data.messages.flatMap((m) => {
        const who = m.direction === "IN" ? "CUSTOMER" : "BOT";
        const body = m.body === "[image]" ? "(sent a photo)" : (m.body ?? "");
        return m.direction === "IN" ? [`[${time(m.createdAt)}] ${who}: ${body}`] : [`[${time(m.createdAt)}] ${who}:`, body, ""];
      }),
      data.turns.length ? "ASSISTANT DECISIONS (oldest first):" : "",
      ...data.turns.map((t) => `- "${t.message}" -> ${t.outcome}`),
    ];
    return lines.filter((l, i, all) => !(l === "" && (all[i - 1] === "" || i === 0))).join("\n").trim();
  }

  async function copyChat() {
    const text = transcript();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Some browsers block the clipboard outside a secure page: fall back to a temporary text box.
      const box = document.createElement("textarea");
      box.value = text;
      document.body.appendChild(box);
      box.select();
      document.execCommand("copy");
      box.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  }

  async function reset() {
    await sendJson("/api/test-chat", "DELETE");
    setProblem("");
    reload();
  }

  async function pretend(id: string) {
    await sendJson("/api/test-chat", "PATCH", { pretendToBe: id || null });
    reload();
  }

  const setup = data?.setup;
  const loading = !setup;
  const disabled = loading || !setup.workerRunning;
  const state = STATE_TAG[data?.state ?? "BOT"] ?? STATE_TAG.BOT;

  return (
    <div>
      <Slate
        eyebrow="Try it yourself"
        title="Test chat"
        lede="Chat with your bot exactly like a customer would, right here. It's the real bot with your real greeting and store data. Nothing is sent to WhatsApp, and none of it shows in your Inbox or numbers."
        actions={
          <span className="flex flex-wrap gap-2">
            <button className="btn" onClick={copyChat} disabled={!data || data.messages.length === 0} title="Copies the whole chat, so you can paste it to Claude and say what to fix">
              {copied ? "Copied ✓" : "Copy chat"}
            </button>
            <button className="btn" onClick={reset}>
              Start over as a new customer
            </button>
          </span>
        }
      />

      <div className="grid items-start gap-6 lg:grid-cols-[26rem_minmax(0,1fr)]">
        <section aria-label="Customer's phone" className="wa-phone" data-reveal>
          <div className="wa-bar">
            <span className="glyph !h-9 !w-9" data-tone="wa" aria-hidden="true">
              <Icon name="chat" size={18} />
            </span>
            <div className="leading-tight">
              <p className="text-sm font-semibold">Your business</p>
              <p className="text-xs opacity-80">{busy ? "typing…" : "online"}</p>
            </div>
          </div>

          <div className="wa-wall" role="log" aria-live="polite" aria-label="Conversation">
            {data && data.messages.length === 0 && !busy && (
              <p className="m-auto max-w-[16rem] rounded-lg px-3 py-2 text-center text-xs" style={{ background: "var(--wa-in)", color: "var(--wa-text)" }}>
                Say “Hi” to start, like a brand-new customer would.
              </p>
            )}
            {data?.messages.map((m) => {
              const mine = m.direction === "IN";
              return (
                <div key={m.id} className="wa-msg" data-from={mine ? "me" : "bot"}>
                  {m.mediaUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={m.mediaUrl} alt="" className="mb-1.5 max-h-48 w-full rounded-lg object-cover" />
                  )}
                  {mine && m.body === "[image]" ? "📷 Photo" : rich(m.body ?? "")}
                  <span className="wa-time">{new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                </div>
              );
            })}
            {busy && (
              <div className="wa-dots" aria-label="The bot is typing">
                <span />
                <span />
                <span />
              </div>
            )}
            <div ref={endRef} />
          </div>

          <div className="flex flex-wrap gap-1.5 px-2 pt-2" style={{ background: "var(--bg-deep)" }}>
            {QUICK_REPLIES.map((q) => (
              <button key={q} type="button" className="btn !px-3 !py-1 !text-xs" disabled={disabled || sending} onClick={() => send(q)}>
                {q}
              </button>
            ))}
            <button type="button" className="btn !px-3 !py-1 !text-xs" disabled={disabled || sending} onClick={() => send("[image]")} title="Send a photo, like a customer's reference picture">
              📷 Photo
            </button>
          </div>
          <form onSubmit={submit} className="wa-compose">
            <input
              className="input !rounded-full"
              placeholder={loading ? "Loading…" : disabled ? "The bot isn't running" : "Type a message"}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={500}
              disabled={disabled}
              aria-label="Message"
            />
            <button className="btn btn-primary !px-3.5" disabled={disabled || sending || !draft.trim()} aria-label="Send">
              <Icon name="send" size={16} />
            </button>
          </form>
        </section>

        <aside className="card card-pad space-y-6" aria-label="Behind the scenes" data-reveal style={{ "--i": 1 } as React.CSSProperties}>
          <div>
            <h2 className="text-lg font-semibold">Behind the scenes</h2>
            <p className="mt-1 text-sm text-sub">What the bot is working with right now, so you can see why it answered the way it did.</p>
          </div>

          {problem && (
            <p role="alert" className="rounded-xl p-3 text-sm" style={{ background: "var(--danger-soft)", color: "var(--danger)" }}>
              {problem}
            </p>
          )}
          {setup && !setup.workerRunning && (
            <p className="rounded-xl p-3 text-sm" style={{ background: "var(--amber-soft)" }} role="status">
              The bot isn&apos;t running, so it can&apos;t answer. It starts together with the app: restart <code className="font-mono">npm run dev</code>.
            </p>
          )}
          {setup && setup.aiOn && setup.aiError && (
            <p role="alert" className="rounded-xl p-3 text-sm" style={{ background: "var(--amber-soft)" }}>
              <strong>The AI model cannot answer right now.</strong> {setup.aiError}{" "}
              <Link href="/automations" className="underline">
                Open the settings
              </Link>
              .
            </p>
          )}
          {setup && setup.workerRunning && !setup.greetingOn && !(setup.aiOn && setup.modelReady) && (
            <p className="rounded-xl p-3 text-sm" style={{ background: "var(--amber-soft)" }} role="status">
              The greeting is switched <strong>off</strong>, so the bot stays silent when someone says hello (the message would wait in your Inbox).{" "}
              <Link href="/automations" className="underline">
                Switch it on
              </Link>
              .
            </p>
          )}

          <ul className="space-y-3 text-sm">
            <Row label="Bot (worker)" tag={loading ? "checking…" : setup.workerRunning ? "running" : "not running"} tone={loading ? undefined : setup.workerRunning ? "good" : "bad"} />
            <Row label="Greeting & menu" tag={loading ? "checking…" : setup.greetingOn ? "on" : "off"} tone={loading ? undefined : setup.greetingOn ? "good" : "warn"} />
            <Row
              label="AI assistant"
              tag={loading ? "checking…" : !setup.aiOn ? "off" : setup.modelReady ? "on · local model" : "on · model not downloaded"}
              tone={loading || !setup.aiOn ? undefined : setup.modelReady ? "good" : "warn"}
            />
            <li className="flex items-start justify-between gap-3">
              <span className="text-sub">Store</span>
              <span className="text-right">
                {loading ? (
                  <span className="tag">checking…</span>
                ) : setup.storeDomain ? (
                  <>
                    <span className="block font-medium">{setup.storeDomain}</span>
                    <span className="block text-xs text-sub">customers see {setup.storeUrl}</span>
                  </>
                ) : (
                  <span className="tag" data-tone="warn">
                    none connected
                  </span>
                )}
              </span>
            </li>
          </ul>

          <div className="space-y-2 border-t border-line pt-5">
            <h3 className="text-sm font-semibold">This chat right now</h3>
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span className="tag" data-tone={state.tone}>
                {state.label}
              </span>
              <span className="text-sub">{STEP_LABEL(data?.botStep ?? null)}</span>
            </p>
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-sub">Tags your team would see:</span>
              {data && data.tags.length > 0 ? (
                data.tags.map((t) => (
                  <span key={t} className="tag" data-tone="info">
                    {t}
                  </span>
                ))
              ) : (
                <span className="text-sub">none yet</span>
              )}
            </p>
          </div>

          <div className="space-y-2 border-t border-line pt-5">
            <label htmlFor="pretend" className="text-sm font-semibold">
              Pretend to be
            </label>
            <select id="pretend" className="input" value={data?.impersonating?.id ?? ""} onChange={(e) => pretend(e.target.value)}>
              <option value="">A brand-new customer (no orders)</option>
              {data?.customersWithOrders.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name ?? c.phone} · {c.orders} order{c.orders === 1 ? "" : "s"}
                </option>
              ))}
            </select>
            <p className="text-xs leading-relaxed text-sub">
              Pick a real customer to see what <strong className="text-ink">Order Tracking (5)</strong> shows them. This only reads their orders: nothing is sent to them, and nothing about them or their orders is changed.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}

function Row({ label, tag, tone }: { label: string; tag: string; tone: string | undefined }) {
  return (
    <li className="flex items-center justify-between gap-3">
      <span className="text-sub">{label}</span>
      <span className="tag" data-tone={tone}>
        {tag}
      </span>
    </li>
  );
}
