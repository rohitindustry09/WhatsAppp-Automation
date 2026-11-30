// Downloads the local AI model into worker/models and checks it (the same code the dashboard's download button uses).
//
//   npm run ai:download
//
// Model:  Qwen2.5-3B-Instruct, Q4_K_M quantisation  (open weights, ~2.1 GB).
// Source: https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF  (Qwen's official repository)
import { DEFAULT_MODEL, downloadModel } from "../src/lib/model-download";

console.log(`Downloading ${DEFAULT_MODEL.file} (${(DEFAULT_MODEL.size / 1e9).toFixed(2)} GB) from huggingface.co. A cut-off download continues where it stopped.`);
let last = 0;
const result = await downloadModel(DEFAULT_MODEL, (phase, received) => {
  const now = Date.now();
  if (phase === "verifying") {
    if (now - last > 500) console.log("\nChecking the file…");
    last = now;
    return;
  }
  if (now - last > 2000) {
    last = now;
    process.stdout.write(`\r  ${((received / DEFAULT_MODEL.size) * 100).toFixed(1)}%  (${(received / 1e6).toFixed(0)} MB)   `);
  }
});
if (!result.ok) {
  console.error(`\n${result.error}`);
  process.exit(1);
}
console.log(`\nDone. The model is in worker/models/${DEFAULT_MODEL.file}`);
