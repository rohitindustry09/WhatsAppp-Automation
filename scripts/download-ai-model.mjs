// Downloads the local AI model (one file) into worker/models and checks its SHA-256 against the value
// Hugging Face publishes for it. A file that doesn't match is deleted, never used.
//
//   npm run ai:download
//
// Model:  Qwen2.5-3B-Instruct, Q4_K_M quantisation  (open weights, ~2.1 GB). Understands more than the 1.5B model, but is slower.
// Source: https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF  (Qwen's official repository)
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";

const FILE = "qwen2.5-3b-instruct-q4_k_m.gguf";
const URL = `https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/${FILE}`;
const SHA256 = "626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d";
const SIZE = 2104932768;

const dir = path.join(process.cwd(), "worker", "models");
const target = path.join(dir, FILE);
const partial = `${target}.part`;

async function sha256(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

mkdirSync(dir, { recursive: true });

if (existsSync(target)) {
  console.log("Model already downloaded, verifying…");
  if ((await sha256(target)) === SHA256) {
    console.log("OK: the file is intact. Nothing to do.");
    process.exit(0);
  }
  console.log("The existing file does not match, downloading again.");
  rmSync(target);
}

// A download that was cut off (a dropped connection) continues from where it stopped instead of starting over.
let received = existsSync(partial) ? statSync(partial).size : 0;
if (received >= SIZE) {
  rmSync(partial); // not a usable partial file
  received = 0;
}
console.log(`${received > 0 ? `Resuming ${FILE} from ${(received / 1e6).toFixed(0)} MB` : `Downloading ${FILE}`} (${(SIZE / 1e9).toFixed(2)} GB) from huggingface.co …`);
const res = await fetch(URL, { redirect: "follow", headers: received > 0 ? { Range: `bytes=${received}-` } : {} });
if (received > 0 && res.status !== 206) {
  // The server did not honour the range: start again from the beginning.
  received = 0;
  rmSync(partial, { force: true });
}
if (!res.ok || !res.body) {
  console.error(`Download failed: HTTP ${res.status}. Run the command again to continue.`);
  process.exit(1);
}

let lastPrint = 0;
const out = createWriteStream(partial, { flags: received > 0 ? "a" : "w" });
const source = Readable.fromWeb(res.body);
source.on("data", (chunk) => {
  received += chunk.length;
  const now = Date.now();
  if (now - lastPrint > 2000) {
    lastPrint = now;
    process.stdout.write(`\r  ${((received / SIZE) * 100).toFixed(1)}%  (${(received / 1e6).toFixed(0)} MB)   `);
  }
});
await pipeline(source, out);
process.stdout.write("\n");

console.log("Verifying checksum…");
if (statSync(partial).size !== SIZE || (await sha256(partial)) !== SHA256) {
  rmSync(partial, { force: true });
  console.error("The downloaded file does not match the published checksum, so it was deleted. Try again.");
  process.exit(1);
}
renameSync(partial, target);
console.log(`Done. Saved to ${path.relative(process.cwd(), target)}`);
