/**
 * The local AI model, an open-source model run inside the worker with node-llama-cpp. Nothing is sent to any outside
 * service: the model file sits in worker/models and answers on this machine.
 *
 * It is loaded once (on the first question, or at start-up when the assistant is switched on), and questions are
 * answered one at a time. One conversation "sequence" is kept for the whole run: every prompt starts with the same
 * fixed instructions, so the model reuses what it already worked out for them and only reads what is new. That is
 * what keeps a reply to a few seconds on a CPU instead of many.
 */
import path from "node:path";
import { existsSync, readdirSync, statSync } from "node:fs";
import type { ChatModel } from "../src/lib/ai-registry";
import { getActiveModelFile } from "../src/lib/model-download";

export const MODEL_DIR = path.join(process.cwd(), "worker", "models");

/**
 * The .gguf the dashboard selected (Setting "ai_model_file"), or the largest .gguf in worker/models when nothing was
 * picked (or the picked file is gone), or null when none has been downloaded.
 */
export async function findModelFile(): Promise<string | null> {
  if (!existsSync(MODEL_DIR)) return null;
  const files = readdirSync(MODEL_DIR)
    .filter((name) => name.endsWith(".gguf"))
    .map((name) => path.join(MODEL_DIR, name));
  if (files.length === 0) return null;
  const preferred = await getActiveModelFile().catch(() => null);
  if (preferred) {
    const chosen = path.join(MODEL_DIR, preferred);
    if (files.includes(chosen)) return chosen;
  }
  return files.sort((a, b) => statSync(b).size - statSync(a).size)[0];
}

const CONTEXT_TOKENS = 4096;
/** Two tracks on one loaded model: the answers, and the short reading of what a customer means (each keeps its own saved work). */
/** (contextSize is per track, so the model keeps TRACKS x CONTEXT_TOKENS cells in memory in total.) */
const TRACKS = 2;
const TEMPERATURE = 0.3; // low: a store assistant should be steady, not creative

type Llama = Awaited<ReturnType<(typeof import("node-llama-cpp"))["getLlama"]>>;
type Model = Awaited<ReturnType<Llama["loadModel"]>>;
type Context = Awaited<ReturnType<Model["createContext"]>>;
type Sequence = ReturnType<Context["getSequence"]>;
type Tracks = { answer: Sequence; understand: Sequence };

export function createLlamaChatModel(): ChatModel {
  let loading: Promise<Tracks> | null = null;
  // Kept so unload() can free the memory: the context holds the sequences, the model the weights, llama the runtime.
  let runtime: { llama: Llama; model: Model; context: Context } | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  async function load(): Promise<Tracks> {
    const modelPath = await findModelFile();
    if (!modelPath) throw new Error("AI model not downloaded (run: npm run ai:download)");

    const { getLlama } = await import("node-llama-cpp");
    const llama = await getLlama();
    const model = await llama.loadModel({ modelPath });
    const context = await model.createContext({ contextSize: CONTEXT_TOKENS, sequences: TRACKS });
    runtime = { llama, model, context };
    return { answer: context.getSequence(), understand: context.getSequence() };
  }

  /** Frees the loaded model so the next question loads whatever file is selected now. In-flight answers fail fast. */
  async function unload(): Promise<void> {
    const r = runtime;
    runtime = null;
    loading = null;
    if (!r) return;
    await r.context.dispose().catch(() => undefined);
    await r.model.dispose().catch(() => undefined);
    await r.llama.dispose().catch(() => undefined);
  }

  /** Loads the model once; a missing file is re-checked on every call, so downloading it needs no worker restart. */
  function ensureLoaded(): Promise<Tracks> {
    loading ??= load().catch((err) => {
      loading = null;
      throw err;
    });
    return loading;
  }

  async function answer(input: { system: string; user: string; maxTokens: number; lane?: "understand" }): Promise<string> {
    const tracks = await ensureLoaded();
    const sequence = input.lane === "understand" ? tracks.understand : tracks.answer;
    const { LlamaChatSession } = await import("node-llama-cpp");
    // A new chat each time (customers never see each other's messages), on the same sequence (so the shared start is reused).
    const session = new LlamaChatSession({ contextSequence: sequence, systemPrompt: input.system });
    try {
      return await session.prompt(input.user, { maxTokens: input.maxTokens, temperature: input.lane === "understand" ? 0 : TEMPERATURE, topP: 0.9 });
    } finally {
      session.dispose({ disposeSequence: false });
    }
  }

  return {
    async warmUp() {
      await ensureLoaded();
    },
    unload,
    complete(input) {
      // A question nobody is waiting for any more (it timed out) is skipped instead of holding up the next one.
      const run = queue.then(() => (input.cancelled?.() ? Promise.reject(new Error("cancelled")) : answer(input)));
      queue = run.catch(() => undefined); // one slow or failed answer must not block the next
      return run;
    },
  };
}
