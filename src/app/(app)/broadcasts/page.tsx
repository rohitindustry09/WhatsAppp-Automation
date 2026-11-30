"use client";

import { useMemo, useState } from "react";
import { EmptyPanel } from "@/components/ui/EmptyPanel";
import { RowsSkeleton } from "@/components/ui/Skeletons";
import { Slate } from "@/components/ui/Slate";
import { sendJson, useApi } from "@/lib/use-api";

interface ContactRow {
  id: string;
  name: string | null;
  phone: string;
  optedIn: boolean;
  blocked: boolean;
}
interface CampaignRow {
  id: string;
  name: string;
  status: string;
  total: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  skipped: number;
}

const STATUS_TONE: Record<string, string> = { RUNNING: "live", PAUSED: "warn", DONE: "good", CANCELLED: "bad" };

export default function BroadcastsPage() {
  const contacts = useApi<{ contacts: ContactRow[] }>("/api/contacts");
  const campaigns = useApi<{ campaigns: CampaignRow[] }>("/api/campaigns", 4000);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [body, setBody] = useState("Hi {{name}}! ");
  const [imageUrl, setImageUrl] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (contacts.data?.contacts ?? []).filter((c) => !q || c.phone.includes(q) || (c.name ?? "").toLowerCase().includes(q));
  }, [contacts.data, query]);
  const sendable = visible.filter((c) => c.optedIn && !c.blocked);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function launch(e: React.FormEvent) {
    e.preventDefault();
    if (!confirm(`Send to ${selected.size} contact${selected.size === 1 ? "" : "s"}? Messages go out slowly, a few seconds apart.`)) return;
    setBusy(true);
    const { ok, data } = await sendJson("/api/campaigns", "POST", {
      name,
      body,
      contactIds: [...selected],
      ...(imageUrl ? { imageUrl } : {}),
    });
    setNotice(ok ? `Queued ${data.queued} messages (${data.skipped} skipped: opted out).` : String(data.error ?? "Failed to start"));
    if (ok) {
      setSelected(new Set());
      setName("");
      campaigns.reload();
    }
    setBusy(false);
  }

  async function act(id: string, action: "PAUSE" | "RESUME" | "CANCEL") {
    await sendJson("/api/campaigns", "PATCH", { id, action });
    campaigns.reload();
  }

  return (
    <div>
      <Slate eyebrow="Bulk messaging" title="Broadcasts" lede="Pick the people, write the message, and it goes out slowly so your number stays safe." />

      <form onSubmit={launch} className="grid gap-4 lg:grid-cols-2">
        <section className="card flex max-h-[34rem] flex-col" aria-label="Choose recipients" data-reveal>
          <div className="space-y-3 border-b border-line p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">Recipients</h2>
              <span className="tag" data-tone="info">
                {selected.size} selected
              </span>
            </div>
            <input className="input" placeholder="Search name or number" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search recipients" />
            <div className="flex gap-2">
              <button type="button" className="btn" onClick={() => setSelected((prev) => new Set([...prev, ...sendable.map((c) => c.id)]))}>
                Select all shown
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => setSelected(new Set())}>
                Clear
              </button>
            </div>
          </div>
          <ul className="rows min-h-0 flex-1 overflow-y-auto">
            {!contacts.data && (
              <li className="grid gap-3 p-5" aria-busy="true">
                {[0, 1, 2, 3].map((i) => (
                  <span key={i} className="sk" style={{ height: 16, width: `${60 + i * 8}%` }} />
                ))}
              </li>
            )}
            {contacts.data && visible.length === 0 && <li className="p-5 text-sm text-sub">No contacts yet. Add some on the Contacts page.</li>}
            {visible.map((c) => {
              const disabled = !c.optedIn || c.blocked;
              return (
                <li key={c.id}>
                  <label className={`flex items-center gap-3 px-5 py-2.5 ${disabled ? "opacity-50" : "cursor-pointer hover:bg-[var(--lav-soft)]"}`}>
                    <input type="checkbox" disabled={disabled} checked={selected.has(c.id)} onChange={() => toggle(c.id)} className="h-4 w-4 accent-[var(--ink)]" />
                    <span className="flex-1 truncate text-sm font-medium">{c.name ?? "—"}</span>
                    <span className="font-mono text-xs text-sub">+{c.phone}</span>
                    {!c.optedIn && <span className="tag" data-tone="bad">opted out</span>}
                  </label>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="card card-pad space-y-4" aria-label="Compose message" data-reveal style={{ "--i": 1 } as React.CSSProperties}>
          <h2 className="text-lg font-semibold">Message</h2>
          <input className="input" placeholder="Campaign name (internal)" value={name} onChange={(e) => setName(e.target.value)} required />
          <textarea className="input min-h-40" value={body} onChange={(e) => setBody(e.target.value)} required aria-label="Message text" />
          <input className="input" type="url" placeholder="Optional image URL (https://…)" value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} />
          <p className="text-xs leading-relaxed text-sub">
            Use <code className="font-mono">{"{{name}}"}</code> for the first name. Sends are spaced 6–14 s apart with a daily cap. Only message people who opted in; replying{" "}
            <em>STOP</em> unsubscribes them automatically.
          </p>
          <button className="btn btn-primary w-full" disabled={busy || selected.size === 0 || !name || !body.trim()}>
            {busy ? "Queuing…" : `Send to ${selected.size} contact${selected.size === 1 ? "" : "s"}`}
          </button>
          {notice && (
            <p role="status" className="text-sm">
              {notice}
            </p>
          )}
        </section>
      </form>

      <h2 className="mb-3 mt-8 text-lg font-semibold">Campaigns</h2>
      <section aria-label="Campaign history" className="card" data-reveal>
        {!campaigns.data ? (
          <RowsSkeleton rows={2} />
        ) : campaigns.data.campaigns.length === 0 ? (
          <EmptyPanel icon="megaphone" heading="No campaigns yet">
            Your first broadcast will show here with live sent, delivered and read counts.
          </EmptyPanel>
        ) : (
          <ul className="rows">
            {campaigns.data?.campaigns.map((c) => (
              <li key={c.id}>
                <div className="row">
                  <div className="min-w-0">
                    <p className="row-name">{c.name}</p>
                    <p className="row-meta">
                      {c.sent}/{c.total - c.skipped} sent · {c.delivered} delivered · {c.read} read · {c.failed} failed
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <span className="tag" data-tone={STATUS_TONE[c.status]}>
                      {c.status.toLowerCase()}
                    </span>
                    {c.status === "RUNNING" && (
                      <button className="btn" onClick={() => act(c.id, "PAUSE")}>
                        Pause
                      </button>
                    )}
                    {c.status === "PAUSED" && (
                      <button className="btn" onClick={() => act(c.id, "RESUME")}>
                        Resume
                      </button>
                    )}
                    {(c.status === "RUNNING" || c.status === "PAUSED") && (
                      <button className="btn btn-quiet" onClick={() => act(c.id, "CANCEL")}>
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
