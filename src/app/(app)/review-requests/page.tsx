"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { EmptyPanel } from "@/components/ui/EmptyPanel";
import { RowsSkeleton } from "@/components/ui/Skeletons";
import { Slate } from "@/components/ui/Slate";
import { DEFAULT_EMAIL_BODY, DEFAULT_EMAIL_SUBJECT, DEFAULT_WHATSAPP_REVIEW, REVIEW_VARIABLES, renderReview } from "@/lib/review-template";
import { sendJson, useApi } from "@/lib/use-api";

interface CustomerRow {
  key: string;
  name: string;
  firstName: string;
  phone: string;
  email: string;
  askedWhatsApp: boolean;
  askedEmail: boolean;
  optedOut: boolean;
  orderCount: number;
  latestOrder: string;
  latestDate: string | null;
  delivery: string;
  products: string[];
  links: string[];
}

interface ListResponse {
  customers: CustomerRow[];
  total: number;
  withPhone: number;
  withEmail: number;
  ordersWithoutContact: number;
  needsReimport: number;
  customerDataHidden: boolean;
  page: number;
  pageSize: number;
  storeName: string;
  emailConfigured: boolean;
  emailQueue: { queued: number; sent: number; failed: number };
}

interface SendResult {
  whatsapp: number;
  email: number;
  skipped: { noPhone: number; noEmail: number; optedOut: number; alreadyAsked: number; notOnTestList: number };
}

type Mode = "confirmed" | "probable";
type Age = "any" | "3m" | "3-12m" | "1-2y" | "2-3y" | "3y+";

/** Days since the order: [at least, at most]. */
const AGE: Record<Age, { label: string; older?: number; newer?: number }> = {
  any: { label: "Any time" },
  "3m": { label: "Last 3 months", newer: 90 },
  "3-12m": { label: "3 to 12 months ago", older: 90, newer: 365 },
  "1-2y": { label: "1 to 2 years ago", older: 365, newer: 730 },
  "2-3y": { label: "2 to 3 years ago", older: 730, newer: 1095 },
  "3y+": { label: "More than 3 years ago", older: 1095 },
};

const DELIVERY: Record<string, string> = { delivered: "Delivered", in_transit: "In transit", out_for_delivery: "Out for delivery", tracking_added: "Shipped", confirmed: "Shipped", label_printed: "Shipped", picked_up: "Shipped" };

const shortDate = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) : "");

export default function ReviewRequestsPage() {
  const [mode, setMode] = useState<Mode>("confirmed");
  const [age, setAge] = useState<Age>("any");
  const [q, setQ] = useState("");
  const [hideAsked, setHideAsked] = useState(true);
  const [page, setPage] = useState(1);

  const range = AGE[age];
  const qs = new URLSearchParams({ mode, q, hideAsked: hideAsked ? "1" : "0", page: String(page) });
  if (range.older !== undefined) qs.set("older", String(range.older));
  if (range.newer !== undefined) qs.set("newer", String(range.newer));
  const list = useApi<ListResponse>(`/api/review-requests?${qs.toString()}`);
  const data = list.data;

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [channels, setChannels] = useState<{ whatsapp: boolean; email: boolean }>({ whatsapp: true, email: false });
  const [name, setName] = useState(`Review request ${new Date().toLocaleDateString([], { day: "numeric", month: "short" })}`);
  const [whatsappBody, setWhatsappBody] = useState(DEFAULT_WHATSAPP_REVIEW);
  const [emailSubject, setEmailSubject] = useState(DEFAULT_EMAIL_SUBJECT);
  const [emailBody, setEmailBody] = useState(DEFAULT_EMAIL_BODY);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };

  function toggle(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  const pageKeys = data?.customers.map((c) => c.key) ?? [];
  const pageAllChosen = pageKeys.length > 0 && pageKeys.every((k) => selected.has(k));

  async function selectEverything() {
    const res = await fetch(`/api/review-requests?${qs.toString()}&keys=1`, { cache: "no-store" });
    const json = (await res.json()) as { keys: string[] };
    setSelected(new Set(json.keys));
  }

  function insert(token: string) {
    const el = bodyRef.current;
    const text = `{{${token}}}`;
    if (!el) {
      setWhatsappBody((b) => `${b}${text}`);
      return;
    }
    const start = el.selectionStart ?? whatsappBody.length;
    const end = el.selectionEnd ?? start;
    setWhatsappBody(`${whatsappBody.slice(0, start)}${text}${whatsappBody.slice(end)}`);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + text.length, start + text.length);
    });
  }

  // The exact message the first chosen customer (or the first one in the list) will get.
  const sample = data?.customers.find((c) => selected.has(c.key)) ?? data?.customers[0];
  const preview = sample && data ? renderReview(whatsappBody, { name: sample.firstName, fullName: sample.name, products: sample.products, links: sample.links, orderNo: sample.latestOrder, storeName: data.storeName }) : "";
  const missingLink = Boolean(sample && sample.links.length === 0 && /\{\{\s*review_links?\s*\}\}/.test(whatsappBody));

  const count = selected.size;
  const canSend = !busy && count > 0 && (channels.whatsapp || channels.email) && (!channels.whatsapp || whatsappBody.trim()) && (!channels.email || (emailSubject.trim() && emailBody.trim())) && name.trim();

  async function send() {
    const chosen = [channels.whatsapp ? "WhatsApp" : "", channels.email ? "email" : ""].filter(Boolean).join(" and ");
    if (!window.confirm(`Send a review request by ${chosen} to ${count} customer${count === 1 ? "" : "s"}?\n\nWhatsApp messages go out slowly (6 to 14 seconds apart) and within safe daily limits, so a long list takes several days. Customers already asked about the same order are skipped.`)) return;
    setBusy(true);
    setNotice("");
    const res = await sendJson("/api/review-requests/send", "POST", {
      name,
      filters: { mode, olderThanDays: range.older, newerThanDays: range.newer },
      keys: [...selected],
      channels: [channels.whatsapp ? "whatsapp" : null, channels.email ? "email" : null].filter(Boolean),
      whatsappBody,
      emailSubject,
      emailBody,
    });
    setBusy(false);
    if (!res.ok) {
      setNotice(String(res.data.error ?? "Could not queue the requests."));
      return;
    }
    const r = res.data as unknown as SendResult;
    const skipped = Object.values(r.skipped).reduce((a, b) => a + b, 0);
    setNotice(`Queued ${r.whatsapp} WhatsApp message${r.whatsapp === 1 ? "" : "s"} and ${r.email} email${r.email === 1 ? "" : "s"}.${skipped ? ` ${skipped} skipped (${[r.skipped.noPhone && `${r.skipped.noPhone} no phone`, r.skipped.noEmail && `${r.skipped.noEmail} no email`, r.skipped.optedOut && `${r.skipped.optedOut} opted out`, r.skipped.alreadyAsked && `${r.skipped.alreadyAsked} already asked`, r.skipped.notOnTestList && `${r.skipped.notOnTestList} not on the test list`].filter(Boolean).join(", ")}).` : ""}`);
    setSelected(new Set());
    list.reload();
  }

  return (
    <div>
      <Slate eyebrow={`${data?.total ?? 0} customers ready`} title="Review requests" lede="Customers whose order was delivered, however long ago. Choose who to ask, write the message once, and each person gets their own name, product and review link." />

      {data?.customerDataHidden && (
        <p className="mb-4 rounded-xl p-3 text-sm" style={{ background: "var(--amber-soft)" }} role="status">
          Shopify is hiding customers&apos; phone numbers and emails from this app, so there is nobody to message yet. In Shopify go to <strong>Settings → Apps and sales channels → Develop apps → your app → Configuration → Protected customer data access</strong>, turn on Name, Email, Phone and Address, save, then press <strong>Import everything</strong> on the Connections page.
        </p>
      )}
      {data && !data.customerDataHidden && data.needsReimport > 0 && (
        <p className="mb-4 rounded-xl p-3 text-sm" style={{ background: "var(--lav-soft)" }} role="status">
          {data.needsReimport} shipped orders were saved before delivery details were kept. Press <strong>Import everything</strong> on the Connections page once, and they will appear here.
        </p>
      )}

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {[
          ["Customers ready", data?.total ?? 0],
          ["Reachable on WhatsApp", data?.withPhone ?? 0],
          ["Reachable by email", data?.withEmail ?? 0],
        ].map(([label, value]) => (
          <div key={String(label)} className="card card-pad">
            <p className="text-xs text-sub">{label}</p>
            <p className="mt-1 text-2xl font-semibold">{value}</p>
          </div>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <select className="input w-auto" value={mode} onChange={(e) => reset(setMode)(e.target.value as Mode)} aria-label="Which orders count as delivered">
          <option value="confirmed">Delivered (confirmed by the courier)</option>
          <option value="probable">Delivered, or shipped over 14 days ago</option>
        </select>
        <select className="input w-auto" value={age} onChange={(e) => reset(setAge)(e.target.value as Age)} aria-label="How long ago they ordered">
          {Object.entries(AGE).map(([id, a]) => (
            <option key={id} value={id}>
              Ordered: {a.label}
            </option>
          ))}
        </select>
        <input className="input min-w-52 flex-1" placeholder="Search name, phone, email, order or product" value={q} onChange={(e) => reset(setQ)(e.target.value)} aria-label="Search customers" />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={hideAsked} onChange={(e) => reset(setHideAsked)(e.target.checked)} />
          Hide customers already asked
        </label>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <section className="card overflow-hidden" aria-label="Customers to ask" data-reveal>
          {!data ? (
            <RowsSkeleton />
          ) : data.customers.length === 0 ? (
            <EmptyPanel icon="orders" heading="Nobody to ask here">
              No delivered orders match these filters. Try &ldquo;Delivered, or shipped over 14 days ago&rdquo;, a wider time range, or turn off &ldquo;Hide customers already asked&rdquo;.
            </EmptyPanel>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3 text-sm" style={{ borderColor: "var(--line)" }}>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={pageAllChosen} onChange={() => setSelected((prev) => { const next = new Set(prev); for (const k of pageKeys) (pageAllChosen ? next.delete(k) : next.add(k)); return next; })} />
                  Select this page
                </label>
                {data.total > data.customers.length && (
                  <button type="button" className="btn btn-quiet" onClick={selectEverything}>
                    Select all {data.total} matching
                  </button>
                )}
                {count > 0 && (
                  <button type="button" className="btn btn-quiet" onClick={() => setSelected(new Set())}>
                    Clear ({count})
                  </button>
                )}
              </div>
              <ul className="rows">
                {data.customers.map((c) => (
                  <li key={c.key}>
                    <label className="row cursor-pointer items-start gap-3">
                      <input type="checkbox" className="mt-1" checked={selected.has(c.key)} onChange={() => toggle(c.key)} />
                      <div className="min-w-0 flex-1">
                        <p className="row-name">
                          {c.name || <span className="font-normal text-sub">No name</span>}
                          <span className="ml-2 font-normal text-sub">
                            {c.orderCount > 1 ? `${c.orderCount} orders · latest ` : ""}
                            {c.latestOrder} · {shortDate(c.latestDate)}
                          </span>
                        </p>
                        <p className="row-meta truncate">{c.products.join(", ") || "No products listed"}</p>
                        <p className="row-meta">
                          {c.phone ? `+${c.phone}` : "No phone"} · {c.email || "No email"}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <span className="tag" data-tone={c.delivery === "delivered" ? "good" : undefined}>
                          {DELIVERY[c.delivery] ?? "Shipped"}
                        </span>
                        {c.askedWhatsApp && <span className="tag">Asked on WhatsApp</span>}
                        {c.askedEmail && <span className="tag">Asked by email</span>}
                        {c.optedOut && <span className="tag" data-tone="bad">Opted out</span>}
                      </div>
                    </label>
                  </li>
                ))}
              </ul>
              {data.total > data.pageSize && (
                <div className="flex items-center justify-center gap-3 border-t px-4 py-3 text-sm" style={{ borderColor: "var(--line)" }}>
                  <button className="btn btn-quiet" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    Previous
                  </button>
                  <span>
                    Page {page} of {pages}
                  </span>
                  <button className="btn btn-quiet" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </section>

        <section className="card card-pad space-y-4 lg:sticky lg:top-4" aria-label="Write the message" data-reveal>
          <h2 className="text-lg font-semibold">Message</h2>
          <div className="flex flex-wrap gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={channels.whatsapp} onChange={(e) => setChannels({ ...channels, whatsapp: e.target.checked })} />
              WhatsApp
            </label>
            <label className="flex items-center gap-2" title={data?.emailConfigured ? undefined : "Email needs SMTP settings on the server"}>
              <input type="checkbox" checked={channels.email} disabled={!data?.emailConfigured} onChange={(e) => setChannels({ ...channels, email: e.target.checked })} />
              Email
            </label>
          </div>
          {data && !data.emailConfigured && (
            <p className="text-xs text-sub">
              Email is off until the server has SMTP settings (<code className="font-mono">SMTP_HOST</code>, <code className="font-mono">SMTP_PORT</code>, <code className="font-mono">SMTP_USER</code>, <code className="font-mono">SMTP_PASS</code>, <code className="font-mono">SMTP_FROM</code>).
            </p>
          )}
          <input className="input" placeholder="Name for this send (internal)" value={name} onChange={(e) => setName(e.target.value)} aria-label="Name for this send" />

          {channels.whatsapp && (
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="rr-body">
                WhatsApp message
              </label>
              <textarea id="rr-body" ref={bodyRef} className="input min-h-44" value={whatsappBody} onChange={(e) => setWhatsappBody(e.target.value)} />
              <div className="flex flex-wrap gap-1.5">
                {REVIEW_VARIABLES.map((v) => (
                  <button key={v.key} type="button" className="tag cursor-pointer" title={v.hint} onClick={() => insert(v.key)}>
                    {`{{${v.key}}}`}
                  </button>
                ))}
              </div>
              <div>
                <p className="mb-1 text-xs text-sub">Preview{sample ? ` for ${sample.name || "the first customer"}` : ""}</p>
                <div className="whitespace-pre-wrap rounded-2xl rounded-tl-sm p-3 text-sm" style={{ background: "var(--wa-out)", color: "var(--wa-text)" }}>
                  {preview || "Choose a customer to see the message."}
                </div>
                {missingLink && <p className="mt-1 text-xs" style={{ color: "var(--amber-deep)" }}>This product has no page in your saved catalogue, so its review link would be empty. Press Import everything on the Connections page.</p>}
              </div>
            </div>
          )}

          {channels.email && (
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="rr-subject">
                Email subject
              </label>
              <input id="rr-subject" className="input" value={emailSubject} onChange={(e) => setEmailSubject(e.target.value)} />
              <label className="text-sm font-medium" htmlFor="rr-email">
                Email message
              </label>
              <textarea id="rr-email" className="input min-h-40" value={emailBody} onChange={(e) => setEmailBody(e.target.value)} />
              <p className="text-xs text-sub">The same {"{{variables}}"} work here. Emails go out about 4 seconds apart.</p>
            </div>
          )}

          <button className="btn btn-primary w-full" disabled={!canSend} onClick={send}>
            {busy ? "Queuing…" : `Send to ${count} customer${count === 1 ? "" : "s"}`}
          </button>
          {notice && (
            <p role="status" className="text-sm">
              {notice} <Link href="/broadcasts" className="underline">See progress in Broadcasts</Link>
            </p>
          )}
          {data && data.emailQueue.queued + data.emailQueue.sent + data.emailQueue.failed > 0 && (
            <p className="text-xs text-sub">
              Emails: {data.emailQueue.queued} waiting · {data.emailQueue.sent} sent · {data.emailQueue.failed} failed
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
