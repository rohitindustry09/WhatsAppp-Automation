"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { Icon } from "@/components/ui/Icon";
import { rich } from "@/components/ui/Rich";
import { Ticks } from "@/components/ui/Ticks";
import { clock, dayKey, dayLabel, listTime } from "@/lib/chat-time";
import { sendJson, useApi } from "@/lib/use-api";

interface ConversationRow {
  id: string;
  state: string;
  unread: number;
  lastPreview: string | null;
  lastMessageAt: string;
  contact: { id: string; name: string | null; phone: string };
}
interface MessageRow {
  id: string;
  direction: "IN" | "OUT";
  body: string | null;
  mediaUrl: string | null;
  status: string;
  source: string;
  createdAt: string;
}
interface OrderRow {
  id: string;
  orderNumber: string;
  total: string;
  currency: string;
  isCOD: boolean;
  codStatus: string;
  fulfillment: string;
}
interface Detail {
  conversation: ConversationRow & {
    messages: MessageRow[];
    contact: ConversationRow["contact"] & { orders: OrderRow[]; optedIn: boolean };
  };
}
type Convo = Detail["conversation"];

type Filter = "all" | "unread" | "human";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "human", label: "Needs human" },
];
const STATE_TONE: Record<string, string | undefined> = { BOT: undefined, NEEDS_HUMAN: "bad", HUMAN: "warn", RESOLVED: "good" };
const STATE_LABEL: Record<string, string> = { BOT: "bot is replying", NEEDS_HUMAN: "needs a person", HUMAN: "a person is chatting", RESOLVED: "resolved" };

const displayName = (c: ConversationRow["contact"]) => c.name ?? `+${c.phone}`;

function ChatRow({ c, active, onOpen }: { c: ConversationRow; active: boolean; onOpen: () => void }) {
  return (
    <li>
      <button type="button" className="wa-row" data-active={active} aria-current={active ? "true" : undefined} onClick={onOpen}>
        <Avatar name={c.contact.name} phone={c.contact.phone} />
        <div className="wa-row-main">
          <div className="wa-row-top">
            <span className="wa-row-name">{displayName(c.contact)}</span>
            <span className="wa-row-time" data-unread={c.unread > 0}>
              {listTime(c.lastMessageAt)}
            </span>
          </div>
          <div className="wa-row-bottom">
            <span className="wa-row-preview">{c.lastPreview ?? "No messages yet"}</span>
            <span className="flex flex-none items-center gap-1.5">
              {c.state === "NEEDS_HUMAN" && (
                <span className="tag" data-tone="bad">
                  human
                </span>
              )}
              {c.unread > 0 && (
                <span className="wa-badge" aria-label={`${c.unread} unread`}>
                  {c.unread}
                </span>
              )}
            </span>
          </div>
        </div>
      </button>
    </li>
  );
}

interface ListProps {
  filter: Filter;
  onFilter: (f: Filter) => void;
  activeId: string | null;
  onOpen: (id: string) => void;
  /** Bumped after a send or state change: a new URL, so the list refetches at once and keeps its search text */
  refresh: number;
}

function ChatList({ filter, onFilter, activeId, onOpen, refresh }: ListProps) {
  const [query, setQuery] = useState("");
  const list = useApi<{ conversations: ConversationRow[] }>(`/api/conversations?filter=${filter}&r=${refresh}`, 3000);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = list.data?.conversations ?? [];
    if (!q) return all;
    return all.filter((c) => displayName(c.contact).toLowerCase().includes(q) || c.contact.phone.includes(q.replace(/^\+/, "")) || (c.lastPreview ?? "").toLowerCase().includes(q));
  }, [list.data, query]);

  return (
    <section aria-label="Chats" className={`flex min-h-0 flex-col border-r border-line ${activeId ? "max-md:hidden" : ""}`} style={{ background: "var(--glass)" }}>
      <div className="wa-listhead">
        <h1 className="wa-listtitle">Chats</h1>
      </div>
      <label className="wa-search">
        <Icon name="search" size={16} />
        <input type="search" placeholder="Search by name, number or message" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search chats" />
      </label>
      <div className="wa-chips" role="group" aria-label="Chat filter">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" className="wa-chip" aria-pressed={filter === f.id} onClick={() => onFilter(f.id)}>
            {f.label}
          </button>
        ))}
      </div>
      <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0">
        {!list.data &&
          [0, 1, 2, 3, 4].map((i) => (
            <li key={i} className="flex items-center gap-3 px-3 py-3" aria-busy="true">
              <span className="sk !rounded-full" style={{ width: 48, height: 48 }} />
              <span className="grid flex-1 gap-2">
                <span className="sk" style={{ height: 13, width: `${35 + i * 8}%` }} />
                <span className="sk" style={{ height: 11, width: "75%" }} />
              </span>
            </li>
          ))}
        {list.data && rows.length === 0 && (
          <li className="p-6 text-center text-sm text-sub">{query ? "No chats match your search." : "No chats yet. They appear when a customer messages you."}</li>
        )}
        {rows.map((c) => (
          <ChatRow key={c.id} c={c} active={activeId === c.id} onOpen={() => onOpen(c.id)} />
        ))}
      </ul>
    </section>
  );
}

function Landing() {
  return (
    <div className="wa-wall !p-0">
      <div className="wa-landing">
        <span className="wa-landing-mark" aria-hidden="true">
          <Icon name="chat" size={36} />
        </span>
        <h2 className="text-2xl font-light">Whatsapp-Automation</h2>
        <p className="text-sm text-sub">Pick a chat to read it and reply. Replying yourself pauses the bot for that customer until you hand the chat back.</p>
      </div>
    </div>
  );
}

function Messages({ messages }: { messages: MessageRow[] }) {
  return (
    <>
      {messages.map((m, i) => {
        const newDay = i === 0 || dayKey(messages[i - 1].createdAt) !== dayKey(m.createdAt);
        const out = m.direction === "OUT";
        return (
          <Fragment key={m.id}>
            {newDay && <div className="wa-daychip">{dayLabel(m.createdAt)}</div>}
            <div className="wa-msg" data-from={out ? "out" : "in"}>
              {m.mediaUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={m.mediaUrl} alt="" className="mb-1.5 max-h-56 rounded-md" />
              )}
              {m.body ? rich(m.body) : null}
              <div className="wa-meta">
                <span>
                  {out && m.source !== "agent" ? `${m.source} · ` : ""}
                  {clock(m.createdAt)}
                </span>
                {out && <Ticks status={m.status} />}
              </div>
            </div>
          </Fragment>
        );
      })}
    </>
  );
}

function ChatPane({ convo, onBack, reload }: { convo: Convo | undefined; onBack: () => void; reload: () => void }) {
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const messageCount = convo?.messages.length ?? 0;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [messageCount]);

  const back = (
    <button type="button" className="wa-icon-btn md:hidden" onClick={onBack} aria-label="Back to chats">
      <span className="inline-block rotate-180">
        <Icon name="chevron" size={20} />
      </span>
    </button>
  );

  if (!convo) {
    return (
      <section aria-label="Chat" className="flex min-h-0 flex-1 flex-col" aria-busy="true">
        <div className="wa-head">
          {back}
          <span className="sk !rounded-full" style={{ width: 40, height: 40 }} />
          <span className="grid gap-2">
            <span className="sk" style={{ width: 120, height: 13 }} />
            <span className="sk" style={{ width: 80, height: 11 }} />
          </span>
        </div>
        <div className="wa-wall" data-wide />
      </section>
    );
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!convo || !draft.trim()) return;
    const body = draft;
    setDraft("");
    await sendJson(`/api/conversations/${convo.id}`, "PATCH", { body });
    reload();
  }

  async function setState(state: string) {
    if (!convo) return;
    await sendJson(`/api/conversations/${convo.id}`, "PATCH", { state });
    reload();
  }

  const order = convo.contact.orders[0];
  return (
    <section aria-label="Chat" className="flex min-h-0 flex-1 flex-col">
      <header className="wa-head">
        {back}
        <Avatar name={convo.contact.name} phone={convo.contact.phone} size="2.5rem" />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-base font-medium">{displayName(convo.contact)}</p>
          <p className="truncate text-xs text-sub">
            +{convo.contact.phone} · {STATE_LABEL[convo.state] ?? convo.state.toLowerCase()}
          </p>
        </div>
        {/* The state is also in the line under the name, so the tag only shows where there is room. */}
        <span className="tag max-xl:hidden" data-tone={STATE_TONE[convo.state]}>
          {convo.state.replace("_", " ").toLowerCase()}
        </span>
        {convo.state !== "BOT" ? (
          <button className="btn flex-none whitespace-nowrap !py-1.5" onClick={() => setState("BOT")}>
            <span>
              Hand back<span className="max-sm:hidden"> to bot</span>
            </span>
          </button>
        ) : (
          <button className="btn flex-none whitespace-nowrap !py-1.5" onClick={() => setState("HUMAN")}>
            Take over
          </button>
        )}
        <button className="btn btn-quiet flex-none whitespace-nowrap !py-1.5" onClick={() => setState("RESOLVED")}>
          Resolve
        </button>
      </header>

      {/* The side panel is hidden below xl, so the latest order is summarised here instead. */}
      {order && (
        <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-xs text-sub xl:hidden" style={{ background: "var(--glass)" }}>
          <Icon name="orders" size={14} />
          <span className="font-semibold text-ink">{order.orderNumber}</span>
          <span className="tag" data-tone={order.isCOD ? "warn" : undefined}>
            {order.isCOD ? `COD · ${order.codStatus.toLowerCase()}` : "Prepaid"}
          </span>
          <span>
            {order.currency} {order.total}
          </span>
        </div>
      )}

      <div className="wa-wall" data-wide role="log" aria-label="Conversation">
        <Messages messages={convo.messages} />
        <div ref={endRef} />
      </div>

      <form onSubmit={send} className="wa-composer">
        <input className="input" placeholder="Type a message. Replying pauses the bot for this chat" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Message" />
        <button className="wa-send" disabled={!draft.trim()} aria-label="Send message">
          <Icon name="send" size={18} />
        </button>
      </form>
    </section>
  );
}

function CustomerPanel({ convo }: { convo: Convo | undefined }) {
  if (!convo) return <aside aria-label="Customer" className="max-xl:hidden" style={{ background: "var(--glass)" }} />;
  return (
    <aside aria-label="Customer" className="min-h-0 space-y-5 overflow-y-auto border-l border-line p-5 max-xl:hidden" style={{ background: "var(--glass)" }}>
      <div className="flex flex-col items-center gap-2 text-center">
        <Avatar name={convo.contact.name} phone={convo.contact.phone} size="5rem" />
        <p className="text-xl font-medium">{convo.contact.name ?? "Unknown"}</p>
        <p className="text-sm text-sub">+{convo.contact.phone}</p>
        {!convo.contact.optedIn && (
          <span className="tag" data-tone="bad">
            opted out of promotions
          </span>
        )}
      </div>
      <div>
        <p className="eyebrow">Recent orders</p>
        <ul className="m-0 mt-2 list-none space-y-2 p-0">
          {convo.contact.orders.length === 0 && <li className="text-sm text-sub">No orders for this number.</li>}
          {convo.contact.orders.map((o) => (
            <li key={o.id} className="card p-3 text-sm">
              <div className="flex justify-between font-semibold">
                <span>{o.orderNumber}</span>
                <span>
                  {o.currency} {o.total}
                </span>
              </div>
              <p className="mt-1 text-xs text-sub">
                {o.isCOD ? `COD · ${o.codStatus.toLowerCase()}` : "Prepaid"} · {o.fulfillment.toLowerCase()}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

export default function ChatsPage() {
  const [filter, setFilter] = useState<Filter>("all");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);

  // One fetch of the open chat, shared by the chat and the customer panel. useApi keeps the previous chat's data
  // while a new one loads, so only a response for the chat that is open is used.
  const detail = useApi<Detail>(activeId ? `/api/conversations/${activeId}` : null, 2500);
  const convo = detail.data && detail.data.conversation.id === activeId ? detail.data.conversation : undefined;
  const reload = () => {
    detail.reload();
    setRefresh((n) => n + 1);
  };

  return (
    // grid-rows-[minmax(0,1fr)] pins the one row to the screen height, so the message box can never be pushed off it
    <div className="shell-bleed grid grid-rows-[minmax(0,1fr)] grid-cols-[minmax(20rem,25rem)_minmax(0,1fr)] max-md:grid-cols-1 xl:grid-cols-[minmax(20rem,25rem)_minmax(0,1fr)_19rem]">
      <ChatList filter={filter} onFilter={setFilter} activeId={activeId} onOpen={setActiveId} refresh={refresh} />
      <div className={`flex min-h-0 flex-col ${activeId ? "" : "max-md:hidden"}`}>
        {activeId ? <ChatPane key={activeId} convo={convo} onBack={() => setActiveId(null)} reload={reload} /> : <Landing />}
      </div>
      {activeId && <CustomerPanel convo={convo} />}
    </div>
  );
}
