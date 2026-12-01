import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import {
  DEFAULT_MODEL,
  MODELS,
  getActiveModelFile,
  getDownloadStatus,
  isModelDownloaded,
  modelByFile,
  modelById,
  setActiveModelFile,
  startModelDownload,
} from "@/lib/model-download";

export const dynamic = "force-dynamic";

const dir = DEFAULT_MODEL.dir;
const ggufFiles = (): string[] => (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".gguf")) : []);

/** The file the worker will load: the dashboard's pick when it is still on disk, else the largest .gguf. */
async function effectiveModelFile(): Promise<string | null> {
  const files = ggufFiles();
  if (files.length === 0) return null;
  const preferred = await getActiveModelFile();
  if (preferred && files.includes(preferred)) return preferred;
  return files.sort((a, b) => statSync(path.join(dir, b)).size - statSync(path.join(dir, a)).size)[0];
}

/** The catalog with per-model state, so the dashboard can offer Download / Use buttons. */
async function modelList() {
  const active = await effectiveModelFile();
  return {
    modelFound: active !== null,
    activeFile: active ? path.basename(active) : null,
    models: MODELS.map((m) => ({
      id: m.id,
      label: m.label,
      blurb: m.blurb,
      file: m.file,
      sizeMB: Math.round(m.size / 1e6),
      downloaded: isModelDownloaded(m),
      active: active === path.join(dir, m.file),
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
  const spec = wanted ?? (activeFile ? modelByFile(path.basename(activeFile)) : undefined) ?? DEFAULT_MODEL;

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
