/**
 * Downloads the local AI model (one file) into worker/models and checks it against the SHA-256 that Hugging Face
 * publishes for it. A file that does not match is deleted, never used. Used by the dashboard's download button and by
 * `npm run ai:download`, so both do exactly the same thing.
 *
 * Models: open-weight instruct models in GGUF Q4_K_M quantisation (Qwen's official repositories, plus
 * ggml-org's Qwen3 mirror), picked in the dashboard. The file the dashboard selects is the one the worker loads.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, statfsSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";

export interface ModelSpec {
  file: string;
  url: string;
  size: number;
  sha256: string;
  dir: string;
}

/** A model the dashboard offers: the download spec plus what to show the shop owner. */
export interface CatalogModel extends ModelSpec {
  id: string;
  label: string;
  blurb: string;
}

const MODELS_DIR = path.join(process.cwd(), "worker", "models");

export const MODELS: CatalogModel[] = [
  {
    id: "qwen2.5-0.5b",
    label: "Qwen2.5 0.5B",
    blurb: "Lightest (~0.5 GB, ~1 GB RAM in use). Fastest replies, weakest answers.",
    file: "qwen2.5-0.5b-instruct-q4_k_m.gguf",
    url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf",
    size: 491400032,
    sha256: "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db",
    dir: MODELS_DIR,
  },
  {
    id: "llama3.2-1b",
    label: "Llama 3.2 1B",
    blurb: "Meta's small model (~0.8 GB, ~1.2 GB RAM in use). Good instruction following, compact.",
    file: "Llama-3.2-1B-Instruct-Q4_K_M.gguf",
    url: "https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf",
    size: 807694464,
    sha256: "6f85a640a97cf2bf5b8e764087b1e83da0fdb51d7c9fab7d0fece9385611df83",
    dir: MODELS_DIR,
  },
  {
    id: "qwen2.5-1.5b",
    label: "Qwen2.5 1.5B",
    blurb: "Balanced (~1.1 GB, ~1.5 GB RAM in use). Good answers for most shops.",
    file: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
    url: "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf",
    size: 1117320736,
    sha256: "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e",
    dir: MODELS_DIR,
  },
  {
    id: "qwen3-1.7b",
    label: "Qwen3 1.7B",
    blurb: "Newer (~1.3 GB). Thinks before answering, so replies are slower.",
    file: "Qwen3-1.7B-Q4_K_M.gguf",
    url: "https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf",
    size: 1282439264,
    sha256: "d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5",
    dir: MODELS_DIR,
  },
  {
    id: "qwen2.5-3b",
    label: "Qwen2.5 3B",
    blurb: "Strongest (~2.1 GB, ~3 GB RAM in use). Best answers, needs a roomy computer.",
    file: "qwen2.5-3b-instruct-q4_k_m.gguf",
    url: "https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf",
    size: 2104932768,
    sha256: "626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d",
    dir: MODELS_DIR,
  },
];

export const DEFAULT_MODEL: ModelSpec = MODELS[1];

export const modelById = (id: string | null | undefined): CatalogModel | undefined => MODELS.find((m) => m.id === id);
export const modelByFile = (file: string | null | undefined): CatalogModel | undefined => MODELS.find((m) => m.file === file);
export const isModelDownloaded = (spec: ModelSpec): boolean => existsSync(path.join(spec.dir, spec.file));

/**
 * The Setting table, imported lazily: downloading a model must keep working without a database (the smoke test,
 * `npm run ai:download` on a machine where the app was never set up). Without one there is simply no pick saved.
 */
async function settingsDb() {
  try {
    return (await import("./db")).db;
  } catch {
    return null;
  }
}

/** The file name the dashboard picked (Setting "ai_model_file"); the worker loads this one. */
export async function getActiveModelFile(): Promise<string | null> {
  const db = await settingsDb();
  if (!db) return null;
  const row = await db.setting.findUnique({ where: { key: "ai_model_file" } }).catch(() => null);
  return row?.value || null;
}

export async function setActiveModelFile(file: string): Promise<void> {
  const db = await settingsDb();
  if (!db) return;
  await db.setting.upsert({ where: { key: "ai_model_file" }, update: { value: file }, create: { key: "ai_model_file", value: file } });
}

/** Forgets the pick (the deleted file is gone): the worker falls back to the largest remaining .gguf, or none. */
export async function clearActiveModelFile(): Promise<void> {
  const db = await settingsDb();
  if (!db) return;
  await db.setting.deleteMany({ where: { key: "ai_model_file" } }).catch(() => undefined);
}

/** Room the file needs on disk, with a little to spare. */
const SPARE_BYTES = 300_000_000;

export type DownloadPhase = "idle" | "downloading" | "verifying" | "done" | "failed";
export interface DownloadStatus {
  phase: DownloadPhase;
  receivedBytes: number;
  totalBytes: number;
  /** The .gguf file being downloaded (when running) */
  file: string | null;
  /** What went wrong (when failed) or what is happening */
  message: string;
}

export type DownloadResult = { ok: true } | { ok: false; error: string };

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

const freeBytes = (dir: string): number | null => {
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
};

/**
 * Downloads and checks the model. A download that was cut off continues from where it stopped. Never throws: the
 * result says whether the file is ready.
 */
export async function downloadModel(spec: ModelSpec = DEFAULT_MODEL, onProgress?: (phase: "downloading" | "verifying", received: number) => void): Promise<DownloadResult> {
  const target = path.join(/*turbopackIgnore: true*/ spec.dir, spec.file);
  const partial = `${target}.part`;
  try {
    mkdirSync(spec.dir, { recursive: true });
    if (existsSync(/*turbopackIgnore: true*/ target)) {
      onProgress?.("verifying", spec.size);
      if ((await sha256Of(target)) === spec.sha256) return { ok: true };
      rmSync(target); // does not match: downloaded again
    }

    let received = existsSync(partial) ? statSync(partial).size : 0;
    if (received >= spec.size) {
      rmSync(partial);
      received = 0;
    }
    const free = freeBytes(spec.dir);
    if (free !== null && free < spec.size - received + SPARE_BYTES) {
      return { ok: false, error: `Not enough free disk space: the model needs about ${((spec.size - received + SPARE_BYTES) / 1e9).toFixed(1)} GB and ${(free / 1e9).toFixed(1)} GB is free.` };
    }

    const res = await fetch(spec.url, { redirect: "follow", headers: received > 0 ? { Range: `bytes=${received}-` } : {} });
    if (received > 0 && res.status !== 206) {
      // The server did not honour the range: start again from the beginning.
      received = 0;
      rmSync(partial, { force: true });
    }
    if (!res.ok || !res.body) return { ok: false, error: `The download failed (HTTP ${res.status}). Try again to continue.` };

    onProgress?.("downloading", received);
    const out = createWriteStream(partial, { flags: received > 0 ? "a" : "w" });
    const source = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
    source.on("data", (chunk: Buffer) => {
      received += chunk.length;
      onProgress?.("downloading", received);
    });
    await pipeline(source, out);

    onProgress?.("verifying", spec.size);
    if (statSync(partial).size !== spec.size || (await sha256Of(partial)) !== spec.sha256) {
      rmSync(partial, { force: true });
      return { ok: false, error: "The downloaded file does not match the published checksum, so it was deleted. Try again." };
    }
    renameSync(partial, target);
    // A model from the dashboard's list becomes the one the worker loads. Files downloaded by hand (tests, scripts)
    // are left alone.
    if (MODELS.some((m) => m.file === spec.file)) await setActiveModelFile(spec.file).catch(() => undefined);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `The download stopped (${err instanceof Error ? err.message : String(err)}). Try again to continue where it left off.` };
  }
}

// ---------------------------------------------------------------------------------------------
// One download at a time, started from the dashboard, with progress the page can poll.
// ---------------------------------------------------------------------------------------------

const SLOT = Symbol.for("whatsapp-automation.model-download");
type Holder = { [SLOT]?: DownloadStatus };

const current = (): DownloadStatus => ((globalThis as Holder)[SLOT] ??= { phase: "idle", receivedBytes: 0, totalBytes: DEFAULT_MODEL.size, file: null, message: "" });
const update = (patch: Partial<DownloadStatus>): void => {
  (globalThis as Holder)[SLOT] = { ...current(), ...patch };
};

export const getDownloadStatus = (): DownloadStatus => ({ ...current() });

/** Starts the download in the background. Does nothing when one is already running. */
export function startModelDownload(spec: ModelSpec = DEFAULT_MODEL): DownloadStatus {
  const now = current();
  if (now.phase === "downloading" || now.phase === "verifying") return getDownloadStatus();
  update({ phase: "downloading", receivedBytes: 0, totalBytes: spec.size, file: spec.file, message: "Starting…" });
  void downloadModel(spec, (phase, received) => update({ phase, receivedBytes: received, message: phase === "verifying" ? "Checking the file…" : "Downloading…" })).then((result) =>
    result.ok ? update({ phase: "done", receivedBytes: spec.size, message: "The model is ready." }) : update({ phase: "failed", message: result.error }),
  );
  return getDownloadStatus();
}
