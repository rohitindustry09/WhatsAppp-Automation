import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import {
  DEFAULT_MODEL,
  MODELS,
  clearActiveModelFile,
  getActiveModelFile,
  getDownloadStatus,
  isModelDownloaded,
  modelByFile,
  modelById,
  setActiveModelFile,
  startModelDownload,
} from "@/lib/model-download";
import { clearAssistantError } from "@/lib/assistant-status";

export const dynamic = "force-dynamic";

const dir = DEFAULT_MODEL.dir;
const ggufFiles = (): string[] => (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".gguf")) : []);

/** The file name the worker will load: the dashboard's pick when it is still on disk, else the largest .gguf. */
async function effectiveModelFile(): Promise<string | null> {
  const files = ggufFiles();
  if (files.length === 0) return null;
  const preferred = await getActiveModelFile();
  if (preferred && files.includes(preferred)) return preferred;
  return files.sort((a, b) => statSync(path.join(dir, b)).size - statSync(path.join(dir, a)).size)[0];
}

/** The catalog with per-model state, so the dashboard can offer Download / Use buttons. */
async function modelList() {
  const active = await effectiveModelFile(); // a bare file name
  return {
    modelFound: active !== null,
    activeFile: active,
    models: MODELS.map((m) => ({
      id: m.id,
      label: m.label,
      blurb: m.blurb,
      file: m.file,
      sizeMB: Math.round(m.size / 1e6),
      downloaded: isModelDownloaded(m),
      active: active === m.file,
    })),
  };
}

/** How the model download is going (the dashboard polls this while it runs). */
export async function GET() {
  return NextResponse.json({ ...getDownloadStatus(), ...(await modelList()) });
}

/**
 * The dashboard's model buttons. `{"model": "<id>"}` downloads that model (or marks it in use when it is already on
 * disk). `?check=1` re-checks the file that is in use against its published checksum and downloads it again if damaged.
 */
export async function POST(request: Request) {
  const url = new URL(request.url);
  const check = url.searchParams.get("check") === "1";
  const body = (await request.json().catch(() => ({}))) as { model?: string };
  const wanted = modelById(body.model ?? url.searchParams.get("model"));

  const activeFile = await effectiveModelFile();
  const spec = wanted ?? (activeFile ? modelByFile(activeFile) : undefined) ?? DEFAULT_MODEL;

  if (!wanted && !check && isModelDownloaded(spec)) {
    // The old "Download the AI model" button pressed while a model exists: nothing to do.
    return NextResponse.json({ ...getDownloadStatus(), ...(await modelList()) });
  }
  if (!check && isModelDownloaded(spec)) {
    // Already on disk: this press means "use this one".
    await setActiveModelFile(spec.file);
    return NextResponse.json({ ...getDownloadStatus(), ...(await modelList()), activated: true });
  }
  return NextResponse.json({ ...startModelDownload(spec), ...(await modelList()) });
}

/** `DELETE /api/ai/model?model=<id>` removes a downloaded .gguf to free disk space. */
export async function DELETE(request: Request) {
  const spec = modelById(new URL(request.url).searchParams.get("model"));
  if (!spec) return NextResponse.json({ error: "Unknown model" }, { status: 400 });

  const status = getDownloadStatus();
  if ((status.phase === "downloading" || status.phase === "verifying") && status.file === spec.file) {
    return NextResponse.json({ error: "That model is downloading right now" }, { status: 409 });
  }
  const target = path.join(spec.dir, spec.file);
  if (existsSync(target)) rmSync(target);
  // If it was the pick, forget the pick: the worker falls back to the largest remaining file, or unloads.
  if ((await getActiveModelFile()) === spec.file) await clearActiveModelFile();
  // No model left at all: whatever problem the dashboard was showing is stale — there is nothing to fail any more.
  if (ggufFiles().length === 0) await clearAssistantError();
  return NextResponse.json({ ...(await modelList()), deleted: spec.file });
}
