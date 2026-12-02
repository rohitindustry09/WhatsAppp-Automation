/**
 * OpenRouter as an alternative AI provider: the same ChatModel interface, but the reply comes from a hosted model
 * over HTTPS instead of a local file. Used when the dashboard's provider pick is "openrouter".
 *
 * The API key is stored encrypted in the Setting table (same AES-256-GCM as the Shopify token). Only the key, the
 * picked model id and the provider name live there — customer chats still go through the same checks as the local
 * model; the difference is that the prompt itself is sent to OpenRouter (a hosted service), which the dashboard says
 * plainly on the card.
 */
import type { ChatModel } from "./ai-registry";
import { decrypt, encrypt } from "./crypto";
import { db } from "./db";

export type AiProvider = "local" | "openrouter";

const PROVIDER_KEY = "ai_provider";
const OR_KEY = "openrouter_key"; // AES-256-GCM encrypted
const OR_MODEL_KEY = "openrouter_model";
const API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MODELS_URL = "https://openrouter.ai/api/v1/models";

async function setting(key: string): Promise<string | null> {
  const row = await db.setting.findUnique({ where: { key } }).catch(() => null);
  return row?.value || null;
}

async function put(key: string, value: string | null): Promise<void> {
  if (value === null) {
    await db.setting.deleteMany({ where: { key } }).catch(() => undefined);
    return;
  }
  await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
}

export async function getAiProvider(): Promise<AiProvider> {
  return (await setting(PROVIDER_KEY)) === "openrouter" ? "openrouter" : "local";
}

export async function setAiProvider(provider: AiProvider): Promise<void> {
  await put(PROVIDER_KEY, provider);
}

export async function getOpenRouterConfig(): Promise<{ hasKey: boolean; model: string | null }> {
  const [key, model] = await Promise.all([setting(OR_KEY), setting(OR_MODEL_KEY)]);
  return { hasKey: Boolean(key), model };
}

/** Saves the key encrypted. An empty string forgets it. */
export async function setOpenRouterKey(apiKey: string): Promise<void> {
  await put(OR_KEY, apiKey.trim() ? encrypt(apiKey.trim()) : null);
}

export async function setOpenRouterModel(model: string): Promise<void> {
  await put(OR_MODEL_KEY, model.trim() || null);
}

/** The ChatModel the bot uses when the provider is openrouter. */
export function createOpenRouterChatModel(): ChatModel {
  return {
    async complete(input) {
      if (input.cancelled?.()) throw new Error("cancelled");
      const [encKey, model] = await Promise.all([setting(OR_KEY), setting(OR_MODEL_KEY)]);
      if (!encKey) throw new Error("OpenRouter API key is not set (Automations → AI assistant)");
      if (!model) throw new Error("No OpenRouter model picked (Automations → AI assistant)");
      let key: string;
      try {
        key = decrypt(encKey);
      } catch {
        throw new Error("The saved OpenRouter key could not be read — save it again on the Automations page");
      }
      const res = await fetch(API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
          "HTTP-Referer": "http://localhost",
          "X-Title": "WhatsApp Automation",
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: input.system },
            { role: "user", content: input.user },
          ],
          max_tokens: input.maxTokens,
          temperature: input.lane === "understand" ? 0 : 0.3,
        }),
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 160);
        throw new Error(`OpenRouter request failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`);
      }
      const json = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
      const text = json.choices?.[0]?.message?.content;
      if (typeof text !== "string" || !text.trim()) throw new Error("OpenRouter returned an empty reply");
      return text;
    },
    // Nothing to load ahead: the model lives on OpenRouter's side.
    warmUp: async () => {},
  };
}

// ---------------------------------------------------------------------------------------------
// The free models OpenRouter currently offers, for the dashboard's picker. Cached for ten minutes:
// the list changes rarely and the fetch is a couple of hundred KB.
// ---------------------------------------------------------------------------------------------

export interface FreeModel {
  id: string;
  name: string;
  context: number;
}

let freeCache: { at: number; models: FreeModel[] } | null = null;

export async function listFreeModels(): Promise<FreeModel[]> {
  if (freeCache && Date.now() - freeCache.at < 10 * 60_000) return freeCache.models;
  const res = await fetch(MODELS_URL);
  if (!res.ok) throw new Error(`Could not reach OpenRouter (HTTP ${res.status})`);
  const json = (await res.json()) as { data?: { id?: string; name?: string; context_length?: number; pricing?: { prompt?: string; completion?: string } }[] };
  const models = (json.data ?? [])
    .filter((m) => m.pricing?.prompt === "0" && m.pricing?.completion === "0" && typeof m.id === "string")
    .map((m) => ({ id: m.id as string, name: m.name ?? (m.id as string), context: m.context_length ?? 0 }))
    .sort((a, b) => b.context - a.context);
  freeCache = { at: Date.now(), models };
  return models;
}
