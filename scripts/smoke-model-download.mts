/**
 * Smoke test for the model download (used by the dashboard button and `npm run ai:download`), against a tiny local
 * server standing in for Hugging Face. Needs no database:
 *
 *   npx tsx scripts/smoke-model-download.mts
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

const { downloadModel, getDownloadStatus, startModelDownload } = await import("../src/lib/model-download");

const checks: { name: string; ok: boolean }[] = [];
function check(name: string, ok: boolean) {
  checks.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
}

const body = randomBytes(3_000_000);
const sha = createHash("sha256").update(body).digest("hex");
const requests: { range: string | undefined }[] = [];
const server = createServer((req, res) => {
  requests.push({ range: req.headers.range });
  if (req.url?.includes("missing")) {
    res.writeHead(404).end();
    return;
  }
  const start = Number(req.headers.range?.match(/bytes=(\d+)-/)?.[1] ?? 0);
  const slice = body.subarray(start);
  res.writeHead(start > 0 ? 206 : 200, { "content-length": slice.length }).end(slice);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const fresh = () => mkdtempSync(path.join(os.tmpdir(), "model-dl-"));
const spec = (dir: string, over: Partial<{ url: string; sha256: string; size: number }> = {}) => ({ file: "m.gguf", url: `${base}/m.gguf`, size: body.length, sha256: sha, dir, ...over });

async function main() {
  let dir = fresh();
  const seen: string[] = [];
  const ok = await downloadModel(spec(dir), (phase) => void (seen.includes(phase) || seen.push(phase)));
  check("the model downloads, is checked, and ends up under its own name", ok.ok && existsSync(path.join(dir, "m.gguf")) && readFileSync(path.join(dir, "m.gguf")).equals(body) && !existsSync(path.join(dir, "m.gguf.part")));
  check("progress is reported while downloading and then while checking", seen.join() === "downloading,verifying");

  const before = requests.length;
  check("a file that is already there and intact is not downloaded again", (await downloadModel(spec(dir))).ok && requests.length === before);

  dir = fresh();
  writeFileSync(path.join(dir, "m.gguf.part"), body.subarray(0, 1_200_000));
  requests.length = 0;
  const resumed = await downloadModel(spec(dir));
  check("a cut-off download continues from where it stopped (only the rest is fetched)", resumed.ok && requests[0]?.range === "bytes=1200000-" && readFileSync(path.join(dir, "m.gguf")).equals(body));

  dir = fresh();
  const bad = await downloadModel(spec(dir, { sha256: "0".repeat(64) }));
  check("a file that does not match the published checksum is deleted and never used", !bad.ok && /checksum/.test(bad.ok ? "" : bad.error) && !existsSync(path.join(dir, "m.gguf")) && !existsSync(path.join(dir, "m.gguf.part")));

  dir = fresh();
  const gone = await downloadModel(spec(dir, { url: `${base}/missing.gguf` }));
  check("a failed download says so in plain words and leaves no half file behind", !gone.ok && /HTTP 404/.test(gone.ok ? "" : gone.error) && !existsSync(path.join(dir, "m.gguf")));

  dir = fresh();
  writeFileSync(path.join(dir, "m.gguf"), "corrupt");
  check("a damaged file already in place is replaced", (await downloadModel(spec(dir))).ok && statSync(path.join(dir, "m.gguf")).size === body.length);

  dir = fresh();
  check("the dashboard starts at idle", getDownloadStatus().phase === "idle");
  const started = startModelDownload(spec(dir));
  check("starting it from the dashboard reports it as running, and a second press does not start another", started.phase === "downloading" && startModelDownload(spec(dir)).phase !== "idle");
  for (let i = 0; i < 100 && getDownloadStatus().phase !== "done" && getDownloadStatus().phase !== "failed"; i++) await new Promise((r) => setTimeout(r, 50));
  check("when it finishes the status says done, with everything received", getDownloadStatus().phase === "done" && getDownloadStatus().receivedBytes === body.length && existsSync(path.join(dir, "m.gguf")));

  console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} passed`);
  process.exitCode = checks.every((c) => c.ok) ? 0 : 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => {
    server.close();
  });
