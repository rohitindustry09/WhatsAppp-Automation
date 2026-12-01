// Downloads the local AI model into worker/models and checks it (the same code the dashboard's download button uses).
//
//   npm run ai:download                 # the default model (Qwen2.5-1.5B)
//   npm run ai:download -- qwen2.5-0.5b # or pick one: qwen2.5-0.5b | qwen2.5-1.5b | qwen3-1.7b | qwen2.5-3b
//
// A cut-off download continues where it stopped.
import "dotenv/config";
import { DEFAULT_MODEL, MODELS, downloadModel, modelById } from "../src/lib/model-download";

const spec = modelById(process.argv[2]) ?? DEFAULT_MODEL;
console.log(`Downloading ${spec.file} (${(spec.size / 1e9).toFixed(2)} GB) from huggingface.co. A cut-off download continues where it stopped.`);
console.log(`Available: ${MODELS.map((m) => m.id).join(", ")}`);
let last = 0;
const result = await downloadModel(spec, (phase, received) => {
  const now = Date.now();
  if (phase === "verifying") {
    if (now - last > 500) console.log("\nChecking the file…");
    last = now;
    return;
  }
  if (now - last > 2000) {
    last = now;
    process.stdout.write(`\r  ${((received / spec.size) * 100).toFixed(1)}%  (${(received / 1e6).toFixed(0)} MB)   `);
  }
});
if (!result.ok) {
  console.error(`\n${result.error}`);
  process.exit(1);
}
console.log(`\nDone. The model is in worker/models/${spec.file}`);
