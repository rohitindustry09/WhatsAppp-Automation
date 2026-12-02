/**
 * The bot talks to "a chat model" through this tiny interface. The real implementation (an open-source model run
 * locally with node-llama-cpp) lives in worker/ai-llama.mts and registers itself at startup; tests register a stand-in.
 * The model only ever turns a prompt into text: it cannot read the database or take any action.
 */
export interface ChatModel {
  /** One reply, as plain text. `system` is the fixed instructions, `user` the facts plus the conversation. */
  complete(input: { system: string; user: string; maxTokens: number; cancelled?: () => boolean; /** "understand": a short reading of the message, kept on its own track so it never disturbs the work saved for the answers */ lane?: "understand" }): Promise<string>;
  /** Optional: load the model ahead of the first question so the first customer doesn't wait. */
  warmUp?(): Promise<void>;
  /** Optional: free the model from memory so the next warmUp loads it again (e.g. after the dashboard picks another file). */
  unload?(): Promise<void>;
}

// Stored on globalThis so the worker and the bot share one registration however the modules get loaded.
const SLOT = Symbol.for("whatsapp-automation.chat-model");
type Holder = { [SLOT]?: ChatModel | null };

// Whether the model is in memory yet. Loading a 1 GB file takes from a few seconds to several minutes depending on the
// computer, and customers who write meanwhile are told so instead of being left to a timeout. With no state set (a test
// double, or a model that was never asked to load) the model counts as ready.
export type ModelState = "idle" | "loading" | "ready" | "failed";
const STATE = Symbol.for("whatsapp-automation.model-state");
export const setModelState = (state: ModelState): void => void ((globalThis as { [STATE]?: ModelState })[STATE] = state);
export const getModelState = (): ModelState => (globalThis as { [STATE]?: ModelState })[STATE] ?? "ready";

export function registerChatModel(model: ChatModel | null): void {
  (globalThis as Holder)[SLOT] = model;
}

export function getChatModel(): ChatModel | null {
  return (globalThis as Holder)[SLOT] ?? null;
}
