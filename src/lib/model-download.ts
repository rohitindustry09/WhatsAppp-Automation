/**
 * Downloads the local AI model (one file) into worker/models and checks it against the SHA-256 that Hugging Face
 * publishes for it. A file that does not match is deleted, never used. Used by the dashboard's download button and by
 * `npm run ai:download`, so both do exactly the same thing.
 *
 * Model:  Qwen2.5-3B-Instruct, Q4_K_M quantisation (open weights, Apache-2.0, about 2.1 GB).
 * Source: https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF (Qwen's official repository)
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

const FILE = "qwen2.5-3b-instruct-q4_k_m.gguf";
export const DEFAULT_MODEL: ModelSpec = {
  file: FILE,
  url: `https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/${FILE}`,
  size: 2104932768,
  sha256: "626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d",
  dir: path.join(process.cwd(), "worker", "models"),
};

/** Room the file needs on disk, with a little to spare. */
const SPARE_BYTES = 300_000_000;

export type DownloadPhase = "idle" | "downloading" | "verifying" | "done" | "failed";
export interface DownloadStatus {
  phase: DownloadPhase;
  receivedBytes: number;
  totalBytes: number;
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

const current = (): DownloadStatus => ((globalThis as Holder)[SLOT] ??= { phase: "idle", receivedBytes: 0, totalBytes: DEFAULT_MODEL.size, message: "" });
const update = (patch: Partial<DownloadStatus>): void => {
  (globalThis as Holder)[SLOT] = { ...current(), ...patch };
};

export const getDownloadStatus = (): DownloadStatus => ({ ...current() });

/** Starts the download in the background. Does nothing when one is already running. */
export function startModelDownload(spec: ModelSpec = DEFAULT_MODEL): DownloadStatus {
  const now = current();
  if (now.phase === "downloading" || now.phase === "verifying") return getDownloadStatus();
  update({ phase: "downloading", receivedBytes: 0, totalBytes: spec.size, message: "Starting…" });
  void downloadModel(spec, (phase, received) => update({ phase, receivedBytes: received, message: phase === "verifying" ? "Checking the file…" : "Downloading…" })).then((result) =>
    result.ok ? update({ phase: "done", receivedBytes: spec.size, message: "The model is ready." }) : update({ phase: "failed", message: result.error }),
  );
  return getDownloadStatus();
}
