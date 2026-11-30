"use client";

import { useState } from "react";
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
  _count: { orders: number };
}

/** Parses "name, phone" or "phone" lines (pasted CSV). */
function parseLines(text: string) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/[,\t;]/).map((p) => p.trim());
      const phoneIndex = parts.findIndex((p) => /\d{5,}/.test(p));
      const phone = parts[phoneIndex] ?? parts[0];
      const name = parts.find((_, i) => i !== phoneIndex);
      return { phone, ...(name ? { name } : {}) };
    });
}

export default function ContactsPage() {
  const [q, setQ] = useState("");
  const { data, reload } = useApi<{ contacts: ContactRow[] }>(`/api/contacts?q=${encodeURIComponent(q)}`);
  const [paste, setPaste] = useState("");
  const [notice, setNotice] = useState("");

  async function addContacts(e: React.FormEvent) {
    e.preventDefault();
    const contacts = parseLines(paste);
    if (contacts.length === 0) return;
    const { ok, data: res } = await sendJson("/api/contacts", "POST", { contacts });
    const invalid = (res.invalid as string[] | undefined) ?? [];
    setNotice(ok ? `Added ${res.added}${invalid.length ? `. Skipped invalid: ${invalid.join(", ")}` : ""}` : String(res.error ?? "Failed"));
    if (ok) {
      setPaste("");
      reload();
    }
  }

  return (
    <div>
      <Slate eyebrow={`${data?.contacts.length ?? 0} people`} title="Contacts" lede="Everyone who has ordered or messaged you, plus numbers you add yourself." />

      <form onSubmit={addContacts} className="card card-pad mb-5 space-y-3" data-reveal>
        <label className="block text-sm font-semibold" htmlFor="paste">
          Add or import numbers
        </label>
        <textarea id="paste" className="input min-h-24 font-mono text-[13px]" placeholder={"Asha, 98765 43210\n+91 91234 56789"} value={paste} onChange={(e) => setPaste(e.target.value)} />
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-primary" disabled={!paste.trim()}>
            Add contacts
          </button>
          <p className="text-xs text-sub">One per line: “name, number” or just the number. Only add people who agreed to hear from you.</p>
        </div>
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
      </form>

      <input className="input mb-4 max-w-sm" placeholder="Search name or number" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search contacts" />

      <div className="card" data-reveal style={{ "--i": 1 } as React.CSSProperties}>
        {!data ? (
          <RowsSkeleton />
        ) : data.contacts.length === 0 ? (
          <EmptyPanel icon="users" heading="No contacts yet">
            Customers appear here when they order or message you. You can also paste numbers above.
          </EmptyPanel>
        ) : (
          <ul className="rows">
            {data?.contacts.map((c) => (
              <li key={c.id}>
                <div className="row">
                  <div className="min-w-0">
                    <p className="row-name">{c.name ?? "Unknown"}</p>
                    <p className="row-meta font-mono">+{c.phone}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-sub">
                      {c._count.orders} order{c._count.orders === 1 ? "" : "s"}
                    </span>
                    <span className="tag" data-tone={c.blocked ? "bad" : c.optedIn ? "good" : "warn"}>
                      {c.blocked ? "blocked" : c.optedIn ? "opted in" : "opted out"}
                    </span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
