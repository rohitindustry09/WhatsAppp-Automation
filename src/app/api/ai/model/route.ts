import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { DEFAULT_MODEL, getDownloadStatus, startModelDownload } from "@/lib/model-download";

export const dynamic = "force-dynamic";

const haveModel = (): boolean => existsSync(DEFAULT_MODEL.dir) && readdirSync(DEFAULT_MODEL.dir).some((name) => name.endsWith(".gguf"));

/** How the model download is going (the dashboard polls this while it runs). */
export async function GET() {
  return NextResponse.json({ ...getDownloadStatus(), modelFound: haveModel(), file: path.basename(DEFAULT_MODEL.file) });
}

/** The dashboard's "Download the AI model" button: starts the same download as `npm run ai:download`, in the background. */
export async function POST(request: Request) {
  // ?check=1: check the file that is there against its published checksum (and download it again if it is damaged).
  const check = new URL(request.url).searchParams.get("check") === "1";
  if (haveModel() && !check) return NextResponse.json({ ...getDownloadStatus(), modelFound: true });
  return NextResponse.json({ ...startModelDownload(), modelFound: haveModel() });
}
