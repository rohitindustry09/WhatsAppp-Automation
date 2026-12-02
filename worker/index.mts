/**
 * WhatsApp worker: the only process that holds the WhatsApp socket.
 * Started together with the dashboard by `npm run dev`. Deploy on a persistent host (not serverless).
 *
 * It stays IDLE until the dashboard's "Show QR code" button sends a CONNECT command
 * (or resumes automatically if this machine was already linked).
 *
 * - writes QR / connection status to the DB for the dashboard
 * - stores inbound messages and runs the chatbot
 * - drains the outbox (QUEUED messages) with throttling
 * - runs the COD-reminder scheduler
 */
import "dotenv/config";
import path from "node:path";
import { existsSync, readFileSync, rmSync } from "node:fs";
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WASocket,
} from "@whiskeysockets/baileys";
import pino from "pino";
import { db } from "../src/lib/db";
import { handleInbound } from "../src/lib/bot";
import { refreshStock, runImport } from "../src/lib/shopify-import";
import { dropStaleCheckouts } from "../src/lib/session";
import { assistantWaiting } from "../src/lib/assistant-limits";
import os from "node:os";
import { FailureBreaker, decide, pacingConfig, pacingFacts, typingDelayMs } from "../src/lib/send-pacing";
import { runOrderAutomation, sendDueReorderReminders, sendDueReviewRequests } from "../src/lib/automations";
import { sendAbandonedReminders } from "../src/lib/abandoned";
import { notifyRestocked } from "../src/lib/restock";
import { drainOneEmail } from "../src/lib/email";
import { getConversation } from "../src/lib/outbox";
import { fromJid, normalizePhone, toJid } from "../src/lib/phone";
import { getWorkspace } from "../src/lib/workspace";
import { nextRealOutboxMessage, processPendingTestMessages, releaseDueTestReplies } from "../src/lib/test-chat";
import { registerChatModel, setModelState, getModelState, type ChatModel } from "../src/lib/ai-registry";
import { createOpenRouterChatModel, getAiProvider } from "../src/lib/openrouter";
import { explainAssistantError, clearAssistantError } from "../src/lib/assistant-status";
import { AI_KEY } from "../src/lib/automation-defaults";
import { createLlamaChatModel, findModelFile } from "./ai-llama.mjs";

const log = pino({ level: "info" });

// A failed database or WhatsApp call inside an event handler must not take the whole worker down. These are
// logged and the worker carries on. A truly unexpected exception exits instead, and `npm run dev` restarts the
// worker (the linked WhatsApp session resumes by itself) so it never keeps running in an unknown state.
process.on("unhandledRejection", (err) => log.error({ err }, "unhandled rejection (worker kept running)"));
process.on("uncaughtException", (err) => {
  log.fatal({ err }, "uncaught exception, exiting so the worker restarts cleanly");
  process.exit(1);
});
const AUTH_DIR = path.join(process.cwd(), "worker", "auth");
const DAILY_CAP = Number(process.env.CAMPAIGN_DAILY_CAP ?? 200);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let sock: WASocket | null = null;
// True only while the WhatsApp link is open. A socket exists during QR/reconnect too, but cannot send.
let isConnected = false;
let accountId = "";
// Set by main(): frees the loaded AI model so the next load uses the file the dashboard picked. WhatsApp stays connected.
let requestModelReload: (() => Promise<void>) | null = null;
// Set when the user cancels pairing, so the close handler goes IDLE instead of reconnecting.
let stopRequested = false;

/** True once a phone has been paired (creds.json only holds `me` after a successful scan). */
function hasLinkedSession(): boolean {
  const file = path.join(AUTH_DIR, "creds.json");
  if (!existsSync(file)) return false;
  try {
    return Boolean((JSON.parse(readFileSync(file, "utf8")) as { me?: unknown }).me);
  } catch {
    return false;
  }
}

async function setStatus(status: string, extra: { qr?: string | null; phone?: string | null } = {}) {
  await db.whatsAppAccount.update({
    where: { id: accountId },
    data: { status, qr: extra.qr ?? null, ...(extra.phone !== undefined ? { phone: extra.phone } : {}) },
  });
}

async function connect() {
  if (sock) return;
  stopRequested = false;
  try {
    // Not a React hook: Baileys' naming just starts with "use".
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();
    const s = makeWASocket({ version, auth: state, logger: pino({ level: "silent" }), browser: ["Whatsapp-Automation", "Chrome", "1.0"] });
    sock = s;

    s.ev.on("creds.update", saveCreds);

    s.ev.on("connection.update", async (u) => {
      if (u.qr) await setStatus("WAITING_QR", { qr: u.qr });
      if (u.connection === "open") {
        isConnected = true;
        await setStatus("CONNECTED", { phone: fromJid(s.user?.id ?? "") });
        log.info("WhatsApp connected");
      }
      if (u.connection === "close") {
        const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        sock = null;
        isConnected = false;

        if (stopRequested) {
          stopRequested = false;
          await setStatus("IDLE", { phone: null });
          return;
        }
        if (code === DisconnectReason.loggedOut) {
          rmSync(AUTH_DIR, { recursive: true, force: true });
          await setStatus("IDLE", { phone: null }); // user clicks "Show QR code" to link again
          return;
        }
        // WhatsApp asks for a restart right after a successful QR scan, so always continue then.
        if (code !== DisconnectReason.restartRequired && !hasLinkedSession()) {
          log.info({ code }, "pairing did not complete (QR expired?), going idle");
          await setStatus("IDLE", { phone: null });
          return;
        }
        await setStatus("RECONNECTING");
        await sleep(code === DisconnectReason.restartRequired ? 500 : 3000);
        void connect();
      }
    });

    s.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;
      for (const m of messages) {
        try {
          await onInbound(m);
        } catch (err) {
          log.error({ err }, "inbound handler failed");
        }
      }
    });

    s.ev.on("messages.update", async (updates) => {
      for (const { key, update } of updates) {
        const status = update.status === 3 ? "DELIVERED" : update.status === 4 ? "READ" : null;
        if (!status || !key.id) continue;
        const msg = await db.message.findUnique({ where: { waId: key.id } });
        if (!msg) continue;
        await db.message.update({ where: { id: msg.id }, data: { status } });
        await db.campaignRecipient.updateMany({ where: { messageId: msg.id }, data: { status } });
      }
    });
  } catch (err) {
    // e.g. no internet while fetching the WhatsApp Web version: go idle so the button works again.
    log.error({ err }, "could not start WhatsApp connection");
    sock = null;
    await setStatus("IDLE", { phone: null });
  }
}

// Baileys' message type lacks fields we read (remoteJidAlt, pushName variants), so keep it loose.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type InboundMessage = any;

async function onInbound(m: InboundMessage) {
  if (m.key.fromMe || !m.message) return;
  const remote: string = m.key.remoteJid ?? "";
  if (remote.endsWith("@g.us") || remote === "status@broadcast") return;

  // Baileys 7 may deliver privacy IDs (@lid); prefer the phone-number JID when present.
  const jid: string = remote.endsWith("@lid") && m.key.remoteJidAlt ? m.key.remoteJidAlt : remote;
  const phone = normalizePhone(fromJid(jid), "");
  if (!phone) return;

  const text: string =
    m.message.conversation ??
    m.message.extendedTextMessage?.text ??
    m.message.imageMessage?.caption ??
    m.message.buttonsResponseMessage?.selectedDisplayText ??
    "";
  const type = m.message.imageMessage ? "image" : m.message.audioMessage ? "audio" : m.message.documentMessage ? "document" : "text";

  const workspace = await getWorkspace();
  const contact = await db.contact.upsert({
    where: { workspaceId_phone: { workspaceId: workspace.id, phone } },
    update: {},
    create: { workspaceId: workspace.id, phone, name: m.pushName ?? null },
  });
  if (contact.blocked) return;

  const conversation = await getConversation(contact.id);
  const waId: string | undefined = m.key.id ?? undefined;
  if (waId && (await db.message.findUnique({ where: { waId } }))) return;

  await db.message.create({
    data: {
      conversationId: conversation.id,
      direction: "IN",
      type,
      body: text || `[${type}]`,
      waId,
      source: "customer",
      status: "READ",
    },
  });
  await db.conversation.update({
    where: { id: conversation.id },
    data: { unread: { increment: 1 }, lastPreview: (text || `[${type}]`).slice(0, 80) },
  });

  // Photos and files have no text: the bot gets a marker like "[image]" so that, when it just asked for details
  // (a custom order's reference photo, say), the photo counts as the customer's answer.
  if (text || type !== "text") await handleInbound(contact, conversation, text || `[${type}]`);
  await db.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
}

async function campaignSentToday(): Promise<number> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return db.message.count({
    where: { source: "campaign", status: { in: ["SENT", "DELIVERED", "READ"] }, createdAt: { gte: start } },
  });
}

const pacing = pacingConfig();
const breaker = new FailureBreaker(pacing);

/** Sends one due message per tick; campaigns get a randomised pause between sends (anti-ban). */
async function drainOutbox() {
  if (!sock || !isConnected) return; // leave messages QUEUED until the link is open
  // Several sends in a row failed: the number may be flagged, so nothing is sent for a while (messages stay queued).
  if (breaker.isOpen()) return;
  // The test customer from the dashboard's Test chat is excluded here: its replies are never sent to WhatsApp.
  const msg = await nextRealOutboxMessage();
  if (!msg) return;

  const contact = msg.conversation.contact;
  if (msg.source === "campaign" && (await campaignSentToday()) >= DAILY_CAP) {
    // Over the daily cap: push to tomorrow morning.
    const next = new Date();
    next.setDate(next.getDate() + 1);
    next.setHours(10, 0, 0, 0);
    await db.message.update({ where: { id: msg.id }, data: { sendAfter: next } });
    return;
  }

  // What the shop starts itself (campaigns, automatic notices) is paced: a daily allowance that grows with the number's
  // age and a smaller one for people who never wrote to us. Replies are never held back. Over the allowance = tomorrow.
  const verdict = decide(await pacingFacts(msg), pacing);
  if (!verdict.send) {
    await db.message.update({ where: { id: msg.id }, data: { sendAfter: verdict.retryAt } });
    log.warn({ reason: verdict.reason, until: verdict.retryAt.toISOString() }, "send held back until tomorrow (safe sending)");
    return;
  }

  try {
    const jid = toJid(contact.phone);
    const [onWhatsApp] = (await sock.onWhatsApp(jid)) ?? [];
    if (!onWhatsApp?.exists) throw new Error("Number is not on WhatsApp");
    // A person takes a moment to type: "typing…" is shown for a short while before a text goes out.
    const typingMs = msg.mediaUrl ? 0 : typingDelayMs(msg.body ?? "", pacing);
    if (typingMs > 0) {
      await sock.sendPresenceUpdate("composing", jid).catch(() => undefined);
      await sleep(typingMs);
      await sock.sendPresenceUpdate("paused", jid).catch(() => undefined);
    }
    const sent = msg.mediaUrl
      ? await sock.sendMessage(jid, { image: { url: msg.mediaUrl }, caption: msg.body ?? "" })
      : await sock.sendMessage(jid, { text: msg.body ?? "" });
    breaker.success();
    await db.message.update({ where: { id: msg.id }, data: { status: "SENT", waId: sent?.key.id ?? null } });
    await db.campaignRecipient.updateMany({ where: { messageId: msg.id }, data: { status: "SENT" } });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    // "Not on WhatsApp" is about that number, not the link: only real sending failures count towards the pause.
    if (!/not on whatsapp/i.test(error)) breaker.failure();
    await db.message.update({ where: { id: msg.id }, data: { status: "FAILED", error } });
    await db.campaignRecipient.updateMany({ where: { messageId: msg.id }, data: { status: "FAILED" } });
    log.error({ err }, "send failed");
  }

  if (msg.source === "campaign") await sleep(3000 + Math.random() * 5000);
}

/** COD orders unconfirmed for 2h get one reminder (automation log prevents repeats). */
async function codReminders() {
  const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const stale = await db.order.findMany({ where: { isCOD: true, codStatus: "PENDING", createdAt: { lte: cutoff } } });
  for (const order of stale) await runOrderAutomation(order.id, "cod_reminder");
}

async function handleCommands() {
  const account = await db.whatsAppAccount.findUnique({ where: { id: accountId } });
  if (!account?.command) return;
  await db.whatsAppAccount.update({ where: { id: accountId }, data: { command: null } });

  if (account.command === "CONNECT") {
    if (sock) return; // already connecting or connected
    await setStatus("CONNECTING");
    void connect();
  }

  if (account.command === "CANCEL") {
    // Abort an unfinished QR pairing. The close handler moves the status to IDLE.
    if (!sock) return void (await setStatus("IDLE", { phone: null }));
    stopRequested = true;
    sock.end(undefined);
  }

  if (account.command === "LOGOUT") {
    if (!sock) return void (await setStatus("IDLE", { phone: null }));
    if (isConnected) {
      await sock.logout().catch(() => undefined); // triggers the loggedOut close path
    } else {
      stopRequested = true;
      sock.end(undefined);
    }
  }

  // Reload only the AI model (no process restart, WhatsApp stays connected): the dashboard's fast fix after
  // switching models or after the model got stuck.
  if (account.command === "RELOAD_MODEL") {
    log.info("model reload requested from the dashboard");
    await requestModelReload?.();
  }

  // The dashboard's "restart" fix button: exit so `npm run dev` / `npm start` (concurrently) starts a fresh worker.
  // The exit code must be non-zero: concurrently only restarts a process that failed, a clean exit stays stopped.
  // The linked WhatsApp session resumes by itself; queued messages wait in the outbox.
  if (account.command === "RESTART") {
    log.info("restart requested from the dashboard");
    process.exit(1);
  }
}

async function heartbeat() {
  await db.whatsAppAccount.update({ where: { id: accountId }, data: { heartbeatAt: new Date() } });
}

const STOCK_REFRESH_MS = Number(process.env.STOCK_REFRESH_MINUTES ?? 10) * 60_000;
const CHANGES_REFRESH_MS = Number(process.env.PRODUCT_REFRESH_MINUTES ?? 60) * 60_000;

/**
 * Background jobs (catalogue refreshes, reminders) run one at a time and never while a customer is waiting for the
 * assistant: on a small server they would compete with the model for memory and the database. A skipped job simply runs
 * the next time round.
 */
let backgroundBusy = false;
async function background(fn: () => Promise<unknown>): Promise<void> {
  if (backgroundBusy || assistantWaiting() > 0) return;
  backgroundBusy = true;
  try {
    await fn();
  } finally {
    backgroundBusy = false;
  }
}

/** A line in the log every few minutes, so a crash on a small server can be traced to running out of memory. */
async function logMemory() {
  const mb = (n: number) => Math.round(n / 1048576);
  const { rss, heapUsed } = process.memoryUsage();
  const free = mb(os.freemem());
  log[free < 300 ? "warn" : "info"]({ rssMB: mb(rss), heapMB: mb(heapUsed), freeMB: free, totalMB: mb(os.totalmem()) }, free < 300 ? "memory is low on this server" : "memory");
}

/** Stores that have been imported at least once (an empty catalogue is the dashboard's to start, not ours). */
const importedStores = () => db.shopifyStore.findMany({ where: { lastSyncAt: { not: null } } });

async function refreshStockAll() {
  for (const store of await importedStores()) {
    try {
      const n = await refreshStock(store);
      log.info({ store: store.domain, products: n }, "stock and prices refreshed");
      // Anyone waiting for something that is available again is told (once).
      const told = await notifyRestocked();
      if (told > 0) log.info({ told }, "back-in-stock messages queued");
    } catch (err) {
      log.warn({ err: String(err) }, "stock refresh failed, will retry");
    }
  }
}

async function refreshChangesAll() {
  for (const store of await importedStores()) {
    try {
      await runImport(store, "changes");
    } catch (err) {
      log.warn({ err: String(err) }, "product refresh skipped");
    }
  }
}

async function loop(fn: () => Promise<void>, ms: number) {
  for (;;) {
    try {
      await fn();
    } catch (err) {
      log.error({ err }, "loop error");
    }
    await sleep(ms);
  }
}

async function main() {
  const workspace = await getWorkspace();
  const account = await db.whatsAppAccount.findFirstOrThrow({ where: { workspaceId: workspace.id } });
  accountId = account.id;
  await db.whatsAppAccount.update({ where: { id: accountId }, data: { command: null } });
  await heartbeat();

  // The local AI model loads on the first question, so this costs nothing while it is switched off or unused.
  const localModel = createLlamaChatModel();
  const remoteModel = createOpenRouterChatModel();
  // One model for the bot: each call goes to the provider picked on the dashboard. The local file only loads when the
  // provider is "local" (the load loop below); OpenRouter needs nothing in memory.
  const chatModel: ChatModel = {
    complete: async (input) => ((await getAiProvider()) === "openrouter" ? remoteModel : localModel).complete(input),
    warmUp: () => localModel.warmUp?.() ?? Promise.resolve(),
    unload: () => localModel.unload?.() ?? Promise.resolve(),
  };
  registerChatModel(chatModel);
  if (!(await findModelFile())) log.info("no AI model downloaded (pick one on the Automations page, or npm run ai:download)");
  else log.info("AI model file found; it is loaded as soon as the AI assistant is switched on");
  // Loads the model when it is wanted (assistant on, file present): at start-up, or right after it was downloaded from
  // the dashboard. The state is shown on the dashboard and customers are told while it loads.
  let loadAttempts = 0;
  let nextLoadAt = 0;
  let loading = false;
  let loaded = false;
  // Which .gguf is in memory, so a different pick on the dashboard is noticed and swapped automatically.
  let loadedModelFile: string | null = null;
  const saveState = (state: string, error?: string, file?: string) =>
    db.setting.upsert({ where: { key: "ai_model_state" }, update: { value: JSON.stringify({ state, error, file, at: new Date().toISOString() }) }, create: { key: "ai_model_state", value: JSON.stringify({ state, error, file, at: new Date().toISOString() }) } }).catch(() => undefined);
  void saveState("idle");
  // Frees the model and lets the load loop below fetch it again (with the file picked on the dashboard). The loop
  // only reloads when the assistant is switched on, same as at start-up.
  requestModelReload = async () => {
    await chatModel.unload?.().catch((err) => log.warn({ err }, "could not unload the AI model"));
    loaded = false;
    loading = false;
    loadAttempts = 0;
    nextLoadAt = 0;
    loadedModelFile = null;
    setModelState("idle");
    await saveState("idle");
    // Whatever problem was showing is stale now: the model is being fetched fresh.
    await clearAssistantError();
    log.info("AI model unloaded; it loads again within a few seconds if the assistant is on");
  };
  void loop(async () => {
    const provider = await getAiProvider();
    if (provider === "openrouter") {
      // Cloud model: nothing to load into memory. If a local model is still loaded, free it.
      if (loaded) await requestModelReload?.();
      if (getModelState() !== "ready") {
        setModelState("ready");
        await saveState("ready", undefined, "OpenRouter");
      }
      return;
    }
    const wanted = await findModelFile().catch(() => null);
    // A different model was picked on the dashboard while one is in memory — or the last file was deleted: free the
    // loaded one, and the load below picks the new file (or stays unloaded when none is left).
    if (loaded && loadedModelFile && (!wanted || path.basename(wanted) !== loadedModelFile)) {
      log.info({ from: loadedModelFile, to: wanted ? path.basename(wanted) : "none" }, "AI model changed on the dashboard; switching");
      await requestModelReload?.();
      return;
    }
    if (!wanted) {
      // No model on disk: any recorded problem is stale — nothing is running that could fail.
      await clearAssistantError();
      return;
    }
    if (loaded || loading || loadAttempts >= 5 || Date.now() < nextLoadAt) return;
    const on = await db.automation.findFirst({ where: { workspaceId: workspace.id, key: AI_KEY } });
    if (!on?.enabled) return;
    loading = true;
    setModelState("loading");
    await saveState("loading");
    log.info("loading the AI model");
    try {
      await chatModel.warmUp?.();
      loaded = true;
      loadedModelFile = path.basename(wanted);
      setModelState("ready");
      await saveState("ready", undefined, loadedModelFile);
      log.info({ model: loadedModelFile }, "AI model ready");
    } catch (err) {
      loadAttempts += 1;
      // Tries again after a pause (longer each time), at most five times: a model that cannot load (not enough memory)
      // must not be reloaded over and over, which only makes the machine worse.
      nextLoadAt = Date.now() + Math.min(10, loadAttempts * 2) * 60_000;
      setModelState("failed");
      await saveState("failed", explainAssistantError(err));
      log.error({ err }, "AI model failed to load; the numbered menu will be used");
    } finally {
      loading = false;
    }
  }, 5_000);

  // Already linked on this machine: resume silently. Otherwise wait for the dashboard button.
  if (hasLinkedSession()) {
    await setStatus("RECONNECTING");
    void connect();
  } else {
    await setStatus("IDLE", { phone: null });
  }

  void loop(drainOutbox, 1500);
  void loop(handleCommands, 1000);
  // Test chat: messages typed on the dashboard are handled by the real bot, and its replies are shown there, not sent.
  void loop(async () => void (await processPendingTestMessages()), 400);
  void loop(async () => void (await releaseDueTestReplies()), 300);
  void loop(heartbeat, 10_000);
  void loop(codReminders, 60_000);
  void loop(async () => void (await dropStaleCheckouts()), 15 * 60_000);
  // Review requests a few days after an order (only when the owner has switched that message on).
  void loop(() => background(sendDueReviewRequests), 30 * 60_000);
  void loop(() => background(sendDueReorderReminders), 60 * 60_000);
  void loop(logMemory, 5 * 60_000);
  // Review-request emails go out one at a time, a few seconds apart.
  void loop(async () => void (await drainOneEmail()), 4_000);
  void loop(() => background(sendAbandonedReminders), 15 * 60_000);
  // The catalogue kept here follows the store: stock and prices every few minutes, a fuller refresh less often.
  // (started a minute after start-up, so they never compete with the model loading and the first customers)
  setTimeout(() => {
    void loop(() => background(refreshStockAll), STOCK_REFRESH_MS);
    void loop(() => background(refreshChangesAll), CHANGES_REFRESH_MS);
  }, 60_000);
  log.info(hasLinkedSession() ? "worker started, resuming linked session" : "worker started, waiting for QR request");
}

main().catch((err) => {
  log.fatal({ err }, "worker failed to start");
  process.exit(1);
});
