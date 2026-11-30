"use client";

import { useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { Slate } from "@/components/ui/Slate";
import { sendJson, useApi } from "@/lib/use-api";

interface WaStatus {
  status: string;
  phone: string | null;
  qr: string | null;
  workerMissing: boolean;
}
interface ImportInfo {
  state: "idle" | "running" | "done" | "failed";
  mode: "full" | "changes" | null;
  phase: string;
  products: number;
  orders: number;
  productsTotal: number | null;
  ordersTotal: number | null;
  removed: number;
  error: string | null;
  warnings: string[];
}
interface ShopifyInfo {
  others?: string[];
  store: { domain: string; lastSyncAt: string | null; _count: { orders: number; products: number } } | null;
  import?: ImportInfo;
}

const n = (value: number) => value.toLocaleString();

function Bar({ label, done, total }: { label: string; done: number; total: number | null }) {
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : null;
  return (
    <div>
      <div className="flex justify-between text-xs text-sub">
        <span>{label}</span>
        <span>{total ? `${n(done)} of ${n(total)}` : n(done)}</span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full" style={{ background: "var(--bg-deep)" }} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
        <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${pct ?? 100}%`, background: "var(--wa)", opacity: pct === null ? 0.35 : 1 }} />
      </div>
    </div>
  );
}

/** Live progress of the import into the local database, then what it ended with. */
function ImportStatus({ info }: { info: ImportInfo }) {
  if (info.state === "idle") return null;
  return (
    <div className="space-y-3 rounded-xl p-4 text-sm" style={{ background: "var(--lav-soft)" }} role="status" aria-live="polite">
      {info.state === "running" && (
        <>
          <p className="font-semibold">{info.mode === "changes" ? "Syncing recent changes…" : "Importing everything…"} <span className="font-normal text-sub">{info.phase}</span></p>
          <Bar label="Products" done={info.products} total={info.productsTotal} />
          <Bar label="Orders" done={info.orders} total={info.ordersTotal} />
          <p className="text-xs text-sub">You can keep using the app. Large stores take a few minutes, and you can leave this page.</p>
        </>
      )}
      {info.state === "done" && (
        <p>
          <span className="tag mr-2" data-tone="good">done</span>
          {info.mode === "changes" ? "Synced" : "Imported"} {n(info.products)} products and {n(info.orders)} orders into the local database.
          {info.removed > 0 && ` ${n(info.removed)} products that no longer exist at Shopify were removed.`}
        </p>
      )}
      {info.state === "failed" && (
        <p role="alert" className="text-danger">
          <span className="tag mr-2" data-tone="bad">failed</span>
          {info.error ?? "The import stopped."} What was already imported is kept; run it again to continue.
        </p>
      )}
      {info.warnings.map((w) => (
        <p key={w} className="rounded-lg p-2.5 text-xs" style={{ background: "var(--amber-soft)", color: "var(--amber-deep)" }}>
          {w}
        </p>
      ))}
    </div>
  );
}

const PLACEHOLDER: Record<string, string> = {
  LOADING: "Checking connection…",
  IDLE: "Click “Show QR code” to link your WhatsApp",
  LOGGED_OUT: "Logged out. Click “Show QR code” to link again",
  CONNECTING: "Starting WhatsApp…",
  WAITING_QR: "Generating QR…",
  RECONNECTING: "Reconnecting…",
  CONNECTED: "Linked ✓",
  STOPPED: "Worker offline",
};

const DESCRIPTION: Record<string, string> = {
  LOADING: "",
  IDLE: "Not linked yet. Nothing connects to WhatsApp until you ask for the QR code.",
  LOGGED_OUT: "This number was logged out. Link it again with a new QR code.",
  CONNECTING: "Starting the WhatsApp connection, the QR code appears in a moment.",
  WAITING_QR: "Open WhatsApp on your phone → Linked devices → Link a device, then scan this code. It refreshes automatically.",
  RECONNECTING: "Restoring the saved WhatsApp session…",
  STOPPED: "The worker is offline.",
};

/** Who the bot and the automatic messages talk to: everyone, or only a list of numbers (for testing with the team). */
function ScopeCard() {
  const scope = useApi<{ mode: "all" | "listed"; numbers: string[] }>("/api/automation-scope");
  const [mode, setMode] = useState<"all" | "listed" | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const shownMode = mode ?? scope.data?.mode ?? "all";
  const shownText = text ?? (scope.data?.numbers ?? []).map((n) => `+${n}`).join("\n");

  async function save() {
    const numbers = shownText.split(/[\n,;]+/).map((n) => n.trim()).filter(Boolean);
    const res = await sendJson("/api/automation-scope", "PUT", { mode: shownMode, numbers });
    if (!res.ok) {
      setNote(String(res.data.error ?? "Could not save."));
      return;
    }
    const rejected = (res.data.rejected as string[] | undefined) ?? [];
    setNote(rejected.length ? `Saved. Not phone numbers, so left out: ${rejected.join(", ")}` : "Saved.");
    setMode(null);
    setText(null);
    scope.reload();
  }

  return (
    <section className="card card-pad space-y-4" aria-labelledby="scope-h" data-reveal>
      <div>
        <h2 id="scope-h" className="text-lg font-semibold">
          Who the bot talks to
        </h2>
        <p className="mt-1 text-sm text-sub">
          Choose all numbers, or only the numbers you list (for example your team while you test). Only those numbers get bot answers, order messages, reminders and campaigns. Messages from everyone else still arrive in Chats for a person to answer, and anything you type in the dashboard is never limited.
        </p>
      </div>
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="radio" name="scope-mode" checked={shownMode === "all"} onChange={() => setMode("all")} />
          All numbers
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="scope-mode" checked={shownMode === "listed"} onChange={() => setMode("listed")} />
          Only these numbers
        </label>
      </div>
      {shownMode === "listed" && (
        <textarea
          className="input min-h-28 font-mono text-[13px]"
          placeholder={"One number per line, with country code\n+91 98765 43210"}
          value={shownText}
          onChange={(e) => setText(e.target.value)}
          aria-label="Numbers the bot may talk to"
        />
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn btn-primary" onClick={save}>
          Save
        </button>
        {scope.data?.mode === "listed" && <span className="tag" data-tone="warn">Testing: {scope.data.numbers.length} number{scope.data.numbers.length === 1 ? "" : "s"} only</span>}
        {note && <span className="text-sm" role="status">{note}</span>}
      </div>
    </section>
  );
}

export default function ConnectPage() {
  const wa = useApi<WaStatus>("/api/whatsapp", 2500);
  const shop = useApi<ShopifyInfo>("/api/shopify", 2000);
  const [domain, setDomain] = useState("");
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [waBusy, setWaBusy] = useState(false);
  const [waError, setWaError] = useState("");
  const importing = shop.data?.import?.state === "running";

  async function connectShopify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage("");
    const { ok, data } = await sendJson("/api/shopify", "POST", { domain, accessToken: token });
    setMessage(ok ? `Connected ${String(data.domain)}. It is now your active store, so import its products and orders next.` : String(data.error ?? "Failed"));
    if (ok) {
      setToken("");
      shop.reload();
    }
    setBusy(false);
  }

  async function sync(mode: "full" | "changes") {
    setMessage("");
    const { ok, data } = await sendJson("/api/shopify", "PUT", { mode });
    if (!ok) setMessage(String(data.error ?? "Could not start the import"));
    shop.reload();
  }

  async function sendCommand(command: "CONNECT" | "CANCEL" | "LOGOUT") {
    setWaBusy(true);
    setWaError("");
    const { ok, data } = await sendJson("/api/whatsapp", "POST", { command });
    if (!ok) setWaError(String(data.error ?? "Could not reach the worker"));
    wa.reload();
    setWaBusy(false);
  }

  const w = wa.data;
  const status = w?.status ?? "LOADING";
  const canStart = status === "IDLE" || status === "LOGGED_OUT";
  const store = shop.data?.store;

  return (
    <div>
      <Slate
        eyebrow={status === "CONNECTED" ? "WhatsApp connected" : "Integrations"}
        live={status === "CONNECTED"}
        title="Connections"
        lede="Link the WhatsApp number your customers talk to, and the Shopify store their orders come from."
      />

      <div className="grid gap-4">
        <section className="card card-pad grid gap-8 md:grid-cols-[300px_1fr]" aria-labelledby="wa-h" data-reveal>
          <div
            className="grid aspect-square w-[300px] max-w-full place-items-center rounded-2xl p-2 text-neutral-700"
            style={{ background: "#fff", border: "1px dashed var(--line-strong)" }}
          >
            {w?.qr ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={w.qr} alt="WhatsApp pairing QR code" width={280} height={280} />
            ) : (
              <p className="px-6 text-center text-sm">{PLACEHOLDER[status] ?? "…"}</p>
            )}
          </div>
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <span className="glyph" data-tone="wa" aria-hidden="true">
                <Icon name="qr" size={22} />
              </span>
              <div>
                <h2 id="wa-h" className="text-lg font-semibold">
                  WhatsApp
                </h2>
                <span className="tag" data-tone={status === "CONNECTED" ? "live" : status === "WAITING_QR" ? "warn" : undefined}>
                  {status === "CONNECTED" ? `+${w?.phone}` : status.replace("_", " ").toLowerCase()}
                </span>
              </div>
            </div>
            <p className="text-sm leading-relaxed text-sub" role="status">
              {status === "CONNECTED" ? `Connected as +${w?.phone}` : DESCRIPTION[status]}
            </p>

            <div className="flex flex-wrap gap-2">
              {canStart && (
                <button className="btn btn-primary" onClick={() => sendCommand("CONNECT")} disabled={waBusy}>
                  Show QR code
                </button>
              )}
              {status === "CONNECTING" && (
                <button className="btn" disabled>
                  Starting…
                </button>
              )}
              {status === "WAITING_QR" && (
                <button className="btn" onClick={() => sendCommand("CANCEL")} disabled={waBusy}>
                  Cancel
                </button>
              )}
              {status === "CONNECTED" && (
                <button className="btn btn-danger" onClick={() => confirm("Disconnect WhatsApp?") && sendCommand("LOGOUT")} disabled={waBusy}>
                  Disconnect
                </button>
              )}
            </div>

            {status === "STOPPED" && (
              <p className="rounded-xl p-3 text-sm" style={{ background: "var(--amber-soft)" }}>
                The WhatsApp worker isn&apos;t running. It starts together with the app, so restart <code className="font-mono">npm start</code>.
              </p>
            )}
            {waError && (
              <p role="alert" className="text-sm text-danger">
                {waError}
              </p>
            )}
            <p className="text-xs leading-relaxed text-sub">
              QR linking uses WhatsApp&apos;s unofficial web protocol. Only message customers who expect to hear from you; bulk or cold messages can get a number banned.
            </p>
          </div>
        </section>

        <ScopeCard />

        <section className="card card-pad space-y-5" aria-labelledby="shop-h" data-reveal style={{ "--i": 1 } as React.CSSProperties}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <span className="glyph" data-tone="lime" aria-hidden="true">
                <Icon name="store" size={22} />
              </span>
              <div>
                <h2 id="shop-h" className="text-lg font-semibold">
                  Shopify
                </h2>
                <p className="text-sm text-sub">
                  {store ? (
                    <>
                      <span className="tag mr-2" data-tone="good">
                        active
                      </span>
                      {`${store.domain} · ${n(store._count.orders)} orders · ${n(store._count.products)} products${store.lastSyncAt ? ` · synced ${new Date(store.lastSyncAt).toLocaleString()}` : " · not imported yet"}`}
                    </>
                  ) : (
                    "Create a custom app in Shopify admin and paste its Admin API access token."
                  )}
                </p>
                {shop.data?.others && shop.data.others.length > 0 && (
                  <p className="mt-1 text-xs text-sub">
                    Connected before, no longer used: {shop.data.others.join(", ")}. Connect one of them again to switch back.
                  </p>
                )}
              </div>
            </div>
            {store && (
              <div className="flex flex-wrap gap-2">
                <button className="btn btn-primary" onClick={() => sync("full")} disabled={importing} title="Every product and every order, saved in the local database so replies are instant">
                  Import everything
                </button>
                {store.lastSyncAt && (
                  <button className="btn" onClick={() => sync("changes")} disabled={importing} title="Only products and orders that changed since the last import">
                    Sync recent changes
                  </button>
                )}
              </div>
            )}
          </div>

          {shop.data?.import && <ImportStatus info={shop.data.import} />}

          <form onSubmit={connectShopify} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
            <input className="input" placeholder="yourstore.myshopify.com" value={domain} onChange={(e) => setDomain(e.target.value)} required aria-label="Shopify domain" />
            <input
              className="input"
              type="password"
              placeholder="Admin API access token (shpat_…)"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              autoComplete="off"
              required
              aria-label="Admin API access token"
            />
            <button className="btn" disabled={busy}>
              {store ? "Update" : "Connect"}
            </button>
          </form>

          {w?.phone && (
            <div className="rounded-2xl p-4 text-sm text-sub" style={{ background: "var(--lav-soft)" }}>
              <p className="font-semibold text-ink">&ldquo;Chat with us&rdquo; button for your store</p>
              <p className="mt-1 leading-relaxed">
                Paste this link into any Shopify button, menu or footer (or an HTML block in the theme editor) so customers can start a WhatsApp chat with this number:
              </p>
              <code className="mt-2 block break-all rounded-lg bg-white/60 p-2 font-mono text-xs text-ink">{`https://wa.me/${w.phone}?text=Hi`}</code>
              <p className="mt-2 leading-relaxed">
                A ready button for the theme editor&apos;s custom HTML block:
              </p>
              <code className="mt-1 block break-all rounded-lg bg-white/60 p-2 font-mono text-xs text-ink">{`<a href="https://wa.me/${w.phone}?text=Hi" target="_blank" rel="noopener" style="display:inline-block;padding:12px 18px;border-radius:999px;background:#25D366;color:#fff;font-weight:600;text-decoration:none">Chat with us on WhatsApp</a>`}</code>
            </div>
          )}
          <div className="rounded-2xl p-4 text-sm text-sub" style={{ background: "var(--lav-soft)" }}>
            <p className="font-semibold text-ink">Live order messages need webhooks</p>
            <p className="mt-1 leading-relaxed">
              In Shopify → Settings → Notifications → Webhooks, point <code className="font-mono">orders/create</code>, <code className="font-mono">orders/cancelled</code>,{" "}
              <code className="font-mono">orders/updated</code> and <code className="font-mono">fulfillments/create</code> at{" "}
              <code className="font-mono">https://YOUR-APP/api/webhooks/shopify</code>, and put the signing secret in <code className="font-mono">SHOPIFY_WEBHOOK_SECRET</code>.
            </p>
          </div>
          {message && (
            <p role="status" className="text-sm">
              {message}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
