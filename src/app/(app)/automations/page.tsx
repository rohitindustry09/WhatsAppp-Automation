"use client";

import { useState, type CSSProperties } from "react";
import { CardsSkeleton } from "@/components/ui/Skeletons";
import { Slate } from "@/components/ui/Slate";
import { AI_KEY, AI_KNOWLEDGE_PLACEHOLDER, GREETING_KEY, GREETING_TEMPLATE } from "@/lib/automation-defaults";
import { sendJson, useApi } from "@/lib/use-api";
import { TEMPLATE_VARIABLES } from "@/lib/template";

interface AutomationRow {
  key: string;
  name: string;
  enabled: boolean;
  template: string;
  codOnly: boolean;
  delayMinutes: number;
  _count: { logs: number };
}

/** Messages that are sent a set time after something happened: how the time is asked for, and what each one needs. */
const TIMED: Record<string, { label: string; suffix: string; perUnit: number; min: number; max: number; note: string } | undefined> = {
  review_request: {
    label: "Ask for a review",
    suffix: "days after the order, once it has shipped.",
    perUnit: 1440,
    min: 1,
    max: 30,
    note: "Needs a review app such as Judge.me on your store. {{review_links}} links to each product's page at the review box. You can also paste your own review-request link into the message.",
  },
  reorder_reminder: {
    label: "Remind to reorder",
    suffix: "days after the order, once it has shipped.",
    perUnit: 1440,
    min: 7,
    max: 180,
    note: "Only for products tagged refill, reorder or consumable in Shopify (incense, oil, camphor...). {{reorder_links}} links to those products.",
  },
  abandoned_cart: {
    label: "Remind after",
    suffix: "hours without finishing the checkout.",
    perUnit: 60,
    min: 1,
    max: 48,
    note: "Only people who already chat with you or ordered before are reminded, once per cart. Needs your Shopify key to be allowed to read checkouts.",
  },
};

const GREETING_VARIABLES = ["name", "store_name", "store_url"];

interface ModelOption {
  id: string;
  label: string;
  blurb: string;
  file: string;
  sizeMB: number;
  downloaded: boolean;
  active: boolean;
}

interface DownloadState {
  phase: "idle" | "downloading" | "verifying" | "done" | "failed";
  receivedBytes: number;
  totalBytes: number;
  file: string | null;
  message: string;
  modelFound: boolean;
  activeFile: string | null;
  models: ModelOption[];
}

const code = (v: string) => (
  <code key={v} className="mr-1.5 font-mono text-xs text-ink">{`{{${v}}}`}</code>
);

export default function AutomationsPage() {
  const { data, reload } = useApi<{ automations: AutomationRow[] }>("/api/automations");
  const model = useApi<{ modelFound: boolean; file: string | null; sizeMB: number | null; lastError: { message: string; at: string } | null; freshAfterMinutes: number; modelState: { state: string; error?: string; file?: string } | null }>("/api/ai", 10000);
  // The model download button: while a download runs the status is read every second and a half.
  const [pressed, setPressed] = useState(false);
  const [dlPoll, setDlPoll] = useState(0);
  const dl = useApi<DownloadState>("/api/ai/model", dlPoll);
  // Where the assistant runs: this computer (local .gguf) or OpenRouter (cloud, free models).
  const prov = useApi<{ provider: "local" | "openrouter"; hasKey: boolean; model: string | null; freeModels: { id: string; name: string; context: number }[] }>("/api/ai/provider");
  const provider = prov.data?.provider ?? "local";
  const [orKey, setOrKey] = useState("");
  const [orModel, setOrModel] = useState("");
  const [orSaved, setOrSaved] = useState("");
  const [providerBusy, setProviderBusy] = useState(false);
  const dlPhase = dl.data?.phase ?? "idle";
  const dlRunning = dlPhase === "downloading" || dlPhase === "verifying";
  const wantPoll = dlRunning || (pressed && dlPhase === "idle") ? 1500 : 0;
  if (wantPoll !== dlPoll) setDlPoll(wantPoll);

  async function startDownload(check = false) {
    setPressed(true);
    await sendJson(`/api/ai/model${check ? "?check=1" : ""}`, "POST");
    dl.reload();
  }

  /** Downloads a model that is not on disk yet, or switches to one that already is. */
  async function pickModel(id: string) {
    setPressed(true);
    await sendJson("/api/ai/model", "POST", { model: id });
    dl.reload();
    model.reload();
  }

  const [restartNote, setRestartNote] = useState("");
  /** Asks the worker to exit; `npm run dev` / `npm start` starts it again within seconds (fresh model, clean state). */
  async function restartWorker() {
    const res = await sendJson("/api/whatsapp", "POST", { command: "RESTART" });
    setRestartNote(res.ok ? "Restarting… back in a few seconds." : "The worker isn't running — start it again with npm run dev.");
    setTimeout(() => model.reload(), 8000);
    setTimeout(() => dl.reload(), 8000);
  }

  /** Fast fix: frees the model inside the running worker and loads the selected file again — WhatsApp stays connected. */
  async function reloadModel() {
    const res = await sendJson("/api/whatsapp", "POST", { command: "RELOAD_MODEL" });
    setRestartNote(res.ok ? "Reloading the model… ready in a few seconds." : "The worker isn't running — start it again with npm run dev.");
    setTimeout(() => model.reload(), 8000);
  }

  /** Removes a downloaded model file to free disk space; the worker switches or unloads by itself. */
  async function deleteModel(m: ModelOption) {
    if (!window.confirm(`Delete ${m.label} (${m.sizeMB} MB) from this computer? You can download it again any time.`)) return;
    await sendJson(`/api/ai/model?model=${encodeURIComponent(m.id)}`, "DELETE");
    dl.reload();
    model.reload();
  }

  async function setProvider(p: "local" | "openrouter") {
    setProviderBusy(true);
    await sendJson("/api/ai/provider", "POST", { provider: p });
    prov.reload();
    model.reload();
    setProviderBusy(false);
  }

  async function saveOpenRouter() {
    await sendJson("/api/ai/provider", "POST", { apiKey: orKey, model: orModel || prov.data?.model || "" });
    setOrKey("");
    setOrSaved("saved");
    prov.reload();
  }
  const [freshHours, setFreshHours] = useState<string | null>(null);
  const [freshSaved, setFreshSaved] = useState(false);
  const [refreshedNote, setRefreshedNote] = useState("");

  async function refreshAll() {
    if (!window.confirm("Start every chat fresh now? The bot will forget all earlier talk and drop unfinished checkouts. Customers' messages stay visible on the dashboard.")) return;
    const res = await sendJson("/api/ai", "POST");
    setRefreshedNote(res.ok ? "All chats refreshed. Everyone's next message starts a new visit." : "Could not refresh the chats. Try again.");
  }

  async function saveFresh() {
    const hours = Number(freshHours);
    if (freshHours === null || !Number.isFinite(hours) || hours < 0) return;
    const res = await sendJson("/api/ai", "PUT", { freshAfterMinutes: Math.round(hours * 60) });
    if (res.ok) {
      setFreshHours(null);
      setFreshSaved(true);
      model.reload();
    }
  }
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState("");

  async function toggle(a: AutomationRow) {
    await sendJson("/api/automations", "PATCH", { key: a.key, enabled: !a.enabled });
    reload();
  }

  async function saveTemplate(a: AutomationRow) {
    const template = drafts[a.key];
    if (template === undefined) return;
    await sendJson("/api/automations", "PATCH", { key: a.key, template });
    setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== a.key)));
    setSaved(a.key);
    reload();
  }

  const greeting = data?.automations.find((a) => a.key === GREETING_KEY);
  const assistant = data?.automations.find((a) => a.key === AI_KEY);
  const orderMessages = data?.automations.filter((a) => a.key !== GREETING_KEY && a.key !== AI_KEY) ?? [];
  const modelReady = model.data?.modelFound ?? false;

  function renderCard(a: AutomationRow, i: number) {
    const isGreeting = a.key === GREETING_KEY;
    const isAi = a.key === AI_KEY;
    const value = drafts[a.key] ?? a.template;
    const dirty = drafts[a.key] !== undefined && drafts[a.key] !== a.template;
    const aiWaitingForInfo = isAi && value.trim() === AI_KNOWLEDGE_PLACEHOLDER.trim();
    return (
      <li key={a.key} className="card card-pad" data-reveal style={{ "--i": i } as CSSProperties}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-lg font-semibold">{a.name}</h3>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-sub">
              <span className="tag" data-tone={a.enabled ? "live" : undefined}>
                {a.enabled ? "On" : "Off"}
              </span>
              {isGreeting && (
                <span className="tag" data-tone="info">
                  When a customer messages you
                </span>
              )}
              {a.codOnly && (
                <span className="tag" data-tone="info">
                  COD only
                </span>
              )}
              {isAi && provider === "openrouter" && (
                <span className="tag" data-tone={prov.data?.hasKey && prov.data?.model ? "good" : "warn"}>
                  OpenRouter{prov.data?.model ? ` · ${prov.data.model}` : " · setup needed"}
                </span>
              )}
              {isAi && provider === "local" && (
                <span className="tag" data-tone={modelReady ? "good" : "warn"}>
                  {modelReady ? `local model · ${model.data?.file ?? ""} (${model.data?.sizeMB} MB)` : "model not downloaded"}
                </span>
              )}
              {isAi && provider === "local" && modelReady && model.data?.modelState?.state === "loading" && <span className="tag" data-tone="info">loading into memory…</span>}
              {isAi && provider === "local" && modelReady && model.data?.modelState?.state === "ready" && <span className="tag" data-tone="good">ready</span>}
              {isAi && provider === "local" && modelReady && model.data?.modelState?.state === "failed" && <span className="tag" data-tone="bad">could not load</span>}
              {isAi &&
                provider === "local" &&
                modelReady &&
                model.data?.modelState?.state === "ready" &&
                model.data.modelState.file &&
                model.data.file &&
                model.data.modelState.file !== model.data.file && (
                  <span className="tag" data-tone="warn">restart worker to use {model.data.file}</span>
                )}
              {isAi && provider === "local" && modelReady && (
                <button className="btn btn-quiet" disabled={dlRunning} onClick={() => startDownload(true)}>
                  {dlRunning ? (dlPhase === "verifying" ? "Checking the file…" : "Downloading…") : "Check / repair the model file"}
                </button>
              )}
              {!isAi && <>sent {a._count.logs} time{a._count.logs === 1 ? "" : "s"}</>}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={a.enabled}
            aria-label={`${a.name} ${a.enabled ? "on" : "off"}`}
            onClick={() => toggle(a)}
            className="switch"
          />
        </div>

        {isGreeting && (
          <p className="mt-3 max-w-[64ch] text-sm leading-relaxed text-sub">
            Sent when someone messages your number, and again if they come back after 24 hours. Customers answer with a number:{" "}
            <strong className="text-ink">1</strong> product inquiry, <strong className="text-ink">2</strong> price &amp; availability, <strong className="text-ink">3</strong> bulk / wholesale,{" "}
            <strong className="text-ink">4</strong> custom order, <strong className="text-ink">5</strong> order tracking. Keep five numbered lines in that order.{" "}
            <code className="font-mono">{"{{store_url}}"}</code> shows your store&apos;s real website address. When this is off, nothing is sent and the message waits for you in the Inbox.
          </p>
        )}

        {isAi && (
          <div className="mt-3 max-w-[70ch] space-y-3 text-sm leading-relaxed text-sub">
            <p>
              Talks to customers like a real assistant, in their own words and language (English, Hindi, Hinglish), instead of a fixed menu. An open-source AI model running on this computer writes every reply. It can{" "}
              <strong className="text-ink">search your imported products</strong> (price, stock, link) and <strong className="text-ink">look up the orders of the customer it is chatting with</strong>, and
              it answers shipping and returns questions from the store info below. It only ever <strong className="text-ink">reads</strong>: it cannot change, cancel or refund anything.
            </p>
            <ul className="list-disc space-y-1 pl-5">
              <li>
                <strong className="text-ink">Privacy:</strong>{" "}
                {provider === "openrouter"
                  ? "answers come from OpenRouter, a hosted AI service — messages leave this computer (still no phone numbers, other customers, or your Shopify token)."
                  : "the model runs on this computer, so nothing is sent to any outside AI service. It never gets phone numbers, other customers, or your Shopify token."}
              </li>
              <li>Refunds, cancellations, complaints and payment problems always go to a person, and the assistant can hand over to your team whenever it is not sure.</li>
              <li>Every reply is checked before it is sent: an unknown link, phone number, price or a promise of a discount is blocked, the assistant gets one chance to fix it, then a person takes over.</li>
              <li>There is an hourly limit per customer. Replies take a few seconds on a CPU. If the model is missing, busy or the limit is reached, the numbered menu answers instead.</li>
            </ul>
          </div>
        )}
        {isAi && prov.data && (
          <div className="mt-3 rounded-xl p-3 text-sm" style={{ background: "var(--lav-soft)" }}>
            <p className="font-semibold text-ink">Where the AI runs</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className={provider === "local" ? "btn btn-primary" : "btn btn-quiet"} disabled={providerBusy} onClick={() => setProvider("local")}>
                This computer · free &amp; private
              </button>
              <button type="button" className={provider === "openrouter" ? "btn btn-primary" : "btn btn-quiet"} disabled={providerBusy} onClick={() => setProvider("openrouter")}>
                OpenRouter · cloud, free models
              </button>
            </div>
            {provider === "openrouter" && (
              <div className="mt-3 space-y-2">
                <p className="text-xs text-sub">
                  Answers come from OpenRouter&apos;s free models — fast, and this computer needs no memory for them. Your messages do leave this computer (still no phone
                  numbers, other customers, or your Shopify token). Get a free key at openrouter.ai/keys.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    className="input w-64"
                    type="password"
                    placeholder={prov.data.hasKey ? "API key saved — paste a new one to replace" : "OpenRouter API key (sk-or-…)"}
                    value={orKey}
                    onChange={(e) => setOrKey(e.target.value)}
                    autoComplete="off"
                    aria-label="OpenRouter API key"
                  />
                  <select className="input w-80" value={orModel || prov.data.model || ""} onChange={(e) => setOrModel(e.target.value)} aria-label="OpenRouter model">
                    <option value="">Pick a free model…</option>
                    {prov.data.freeModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({Math.round(m.context / 1000)}k)
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn btn-primary" onClick={saveOpenRouter}>
                    Save
                  </button>
                  {orSaved && <span className="tag" data-tone="good">{orSaved}</span>}
                </div>
                {!prov.data.hasKey && <p className="text-xs" style={{ color: "#b45309" }}>An API key is needed before OpenRouter can answer.</p>}
                {prov.data.hasKey && !prov.data.model && <p className="text-xs" style={{ color: "#b45309" }}>Pick a model above and save.</p>}
              </div>
            )}
          </div>
        )}
        {isAi && provider === "local" && dl.data?.models && (
          <div className="mt-3 rounded-xl p-3 text-sm" style={{ background: "var(--lav-soft)" }}>
            <p className="font-semibold text-ink">AI model</p>
            <p className="mt-1 text-sub">
              Pick the one that fits this computer&apos;s memory. Only the selected model is loaded; the others stay on disk unused. The worker picks it up within a minute, or right away after a restart if a different model was already loaded. You can also run{" "}
              <code className="font-mono">npm run ai:download</code> in the project folder.
            </p>
            <ul className="mt-2 space-y-2">
              {dl.data.models.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium text-ink">{m.label}</span>{" "}
                    <span className="text-xs text-sub">
                      {m.blurb} · {m.sizeMB} MB
                    </span>
                  </span>
                  <span className="ml-auto flex items-center gap-2">
                    {m.active ? (
                      <span className="tag" data-tone="good">In use</span>
                    ) : m.downloaded ? (
                      <button type="button" className="btn btn-quiet" onClick={() => pickModel(m.id)}>
                        Use this model
                      </button>
                    ) : (
                      <button type="button" className="btn btn-quiet" disabled={dlRunning} onClick={() => pickModel(m.id)}>
                        {dlRunning && dl.data?.file === m.file ? "Downloading…" : `Download ${m.sizeMB} MB`}
                      </button>
                    )}
                    {m.downloaded && (
                      <button type="button" className="btn btn-quiet" onClick={() => deleteModel(m)} aria-label={`Delete ${m.label}`}>
                        Delete
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {dlRunning && dl.data && (
              <div className="mt-2">
                <progress className="w-full" max={dl.data.totalBytes} value={dl.data.receivedBytes} aria-label="Model download progress" />
                <p className="mt-1 text-xs">
                  {dlPhase === "verifying"
                    ? "Checking the file…"
                    : `${Math.round((dl.data.receivedBytes / dl.data.totalBytes) * 100)}%  (${Math.round(dl.data.receivedBytes / 1e6)} of ${Math.round(dl.data.totalBytes / 1e6)} MB). You can leave this page; the download keeps going.`}
                </p>
              </div>
            )}
            {dlPhase === "failed" && dl.data?.message && (
              <p className="mt-2" role="alert">
                {dl.data.message}
              </p>
            )}
            {(() => {
              const st = model.data?.modelState;
              const workerText = !st || st.state === "idle" ? "not loaded yet (loads within a minute once the assistant is on)" : st.state === "loading" ? "loading into memory…" : st.state === "ready" ? `ready (${st.file ?? "?"})` : "failed to load";
              const mismatch = st?.state === "ready" && st.file && dl.data.activeFile && st.file !== dl.data.activeFile;
              return (
                <div className="mt-2 text-xs text-sub">
                  <p>
                    Selected: <span className="font-medium text-ink">{dl.data.activeFile ?? "none"}</span> · Worker: {workerText}
                    {mismatch && " — reload the model to switch to the selected one"}
                  </p>
                  {mismatch && (
                    <button type="button" className="btn btn-quiet mt-1" onClick={reloadModel}>
                      Reload the model now
                    </button>
                  )}
                </div>
              );
            })()}
          </div>
        )}
        {isAi && provider === "local" && !dl.data?.modelFound && model.data && (
          <p className="mt-3 rounded-xl p-3 text-sm" style={{ background: "var(--amber-soft)" }} role="status">
            The AI model isn&apos;t downloaded yet. Pick one above (once), or run <code className="font-mono">npm run ai:download</code> in the project folder.
          </p>
        )}
        {isAi && provider === "local" && modelReady && dlPhase === "done" && (
          <p className="mt-3 rounded-xl p-3 text-sm" style={{ background: "var(--lav-soft)" }} role="status">
            The model is downloaded. It loads in the background within a minute, and the assistant starts answering with it.
          </p>
        )}
        {isAi && model.data?.lastError && (
          <div className="mt-3 rounded-xl p-3 text-sm" style={{ background: "var(--amber-soft)" }} role="alert">
            <p>{model.data.lastError.message}</p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button type="button" className="btn btn-primary" onClick={restartWorker}>
                Restart the worker
              </button>
              {restartNote && <span className="text-xs">{restartNote}</span>}
            </div>
          </div>
        )}
        {isAi && model.data && (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            <label htmlFor="fresh-after">Start a chat fresh after</label>
            <input
              id="fresh-after"
              className="input w-24"
              type="number"
              min={0}
              step={0.5}
              value={freshHours ?? String(model.data.freshAfterMinutes / 60)}
              onChange={(e) => {
                setFreshHours(e.target.value);
                setFreshSaved(false);
              }}
            />
            <span>hours without a message (0 = never)</span>
            <button className="btn btn-primary" disabled={freshHours === null} onClick={saveFresh}>
              Save
            </button>
            {freshSaved && <span className="tag" data-tone="good">saved</span>}
            <button className="btn btn-quiet" onClick={refreshAll}>
              Refresh all chats now
            </button>
            {refreshedNote && <span className="tag" data-tone="good">{refreshedNote}</span>}
            <p className="w-full text-xs opacity-70">After that long a quiet spell, the customer&apos;s next message starts a new visit: the bot forgets the old talk and any half-finished checkout, and a chat left waiting for your team goes back to the bot. The messages stay visible on the dashboard.</p>
          </div>
        )}
        {aiWaitingForInfo && (
          <p className="mt-3 rounded-xl p-3 text-sm" style={{ background: "var(--lav-soft)" }} role="status">
            Replace the text below with your real shipping, returns and contact details. Until you do, the assistant only routes questions and never answers by itself.
          </p>
        )}

        <textarea
          className={`input mt-4 font-mono text-[13px] leading-relaxed ${isAi ? "min-h-40" : "min-h-28"}`}
          value={value}
          onChange={(e) => setDrafts((d) => ({ ...d, [a.key]: e.target.value }))}
          aria-label={isAi ? "Store info the assistant may use" : `${a.name} message template`}
        />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button className="btn btn-primary" disabled={!dirty} onClick={() => saveTemplate(a)}>
            {isAi ? "Save store info" : "Save message"}
          </button>
          {isGreeting && a.template !== GREETING_TEMPLATE && value !== GREETING_TEMPLATE && (
            <button className="btn btn-quiet" onClick={() => setDrafts((d) => ({ ...d, [a.key]: GREETING_TEMPLATE }))}>
              Restore default text
            </button>
          )}
          {saved === a.key && !dirty && <span className="text-sm text-wa">Saved</span>}
        </div>
        {TIMED[a.key] && (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            <label htmlFor={`delay-${a.key}`}>{TIMED[a.key]!.label}</label>
            <input
              id={`delay-${a.key}`}
              className="input w-20"
              type="number"
              min={TIMED[a.key]!.min}
              max={TIMED[a.key]!.max}
              defaultValue={Math.round(a.delayMinutes / TIMED[a.key]!.perUnit)}
              onBlur={async (e) => {
                const t = TIMED[a.key]!;
                const amount = Math.min(t.max, Math.max(t.min, Math.round(Number(e.target.value) || t.min)));
                await sendJson("/api/automations", "PATCH", { key: a.key, delayMinutes: amount * t.perUnit });
                reload();
              }}
            />
            <span>{TIMED[a.key]!.suffix}</span>
            <p className="w-full text-xs opacity-70">{TIMED[a.key]!.note} It is off until you turn it on.</p>
          </div>
        )}
        {!isAi && <p className="mt-3 text-xs text-sub">Variables: {(isGreeting ? GREETING_VARIABLES : [...TEMPLATE_VARIABLES]).map(code)}</p>}
      </li>
    );
  }

  return (
    <div>
      <Slate
        eyebrow="Messages sent automatically"
        title="Order messages"
        lede="Turn any automatic message on or off and edit its wording. Order messages are sent at most once per order."
      />

      {!data && <CardsSkeleton />}

      {greeting && (
        <section aria-labelledby="greet-h" className="mb-8">
          <h2 id="greet-h" className="mb-3 text-sm font-semibold text-sub">
            When a customer messages you
          </h2>
          <ul className="grid gap-4">{renderCard(greeting, 0)}</ul>
        </section>
      )}

      {assistant && (
        <section aria-labelledby="ai-h" className="mb-8">
          <h2 id="ai-h" className="mb-3 text-sm font-semibold text-sub">
            When a customer asks something in their own words
          </h2>
          <ul className="grid gap-4">{renderCard(assistant, 1)}</ul>
        </section>
      )}

      {data && (
        <section aria-labelledby="orders-h">
          <h2 id="orders-h" className="mb-3 text-sm font-semibold text-sub">
            When an order changes
          </h2>
          <ul className="grid gap-4">{orderMessages.map((a, i) => renderCard(a, i + 1))}</ul>
        </section>
      )}
    </div>
  );
}
