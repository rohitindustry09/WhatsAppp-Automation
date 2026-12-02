import { db } from "./db";

const SETTING = "assistant_last_error";

/** Problems with the local AI model in plain words, with the next step. */
export function explainAssistantError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);

  if (/not downloaded/i.test(raw)) return "The AI model isn't downloaded yet, so the numbered menu is being used. Run npm run ai:download in the project folder, then restart.";
  if (/memory|alloc|enomem|out of/i.test(raw)) return "There isn't enough free memory to run the AI model, so the numbered menu is being used. Close other programs and restart the app.";
  if (/timed? ?out/i.test(raw)) return "The AI model took too long to answer, so the numbered menu was used. A busy or slow computer can cause this — try a smaller model (0.5B or 1.5B) in Order messages, or close other programs.";
  if (/openrouter/i.test(raw)) return `The OpenRouter connection had a problem (${raw.slice(0, 140)}), so the numbered menu was used. Check the API key and picked model on this page.`;
  return `The AI model had a problem (${raw.slice(0, 160)}), so the numbered menu was used.`;
}

/** Saved in the database so the dashboard (a separate process from the bot) can show it. Never throws. */
export async function recordAssistantError(err: unknown): Promise<void> {
  try {
    const value = JSON.stringify({ message: explainAssistantError(err), at: new Date().toISOString() });
    await db.setting.upsert({ where: { key: SETTING }, update: { value }, create: { key: SETTING, value } });
  } catch {
    // reporting a problem must never cause another one
  }
}

export async function clearAssistantError(): Promise<void> {
  try {
    await db.setting.deleteMany({ where: { key: SETTING } });
  } catch {
    // see above
  }
}

export async function getAssistantError(): Promise<{ message: string; at: string } | null> {
  try {
    const row = await db.setting.findUnique({ where: { key: SETTING } });
    return row ? (JSON.parse(row.value) as { message: string; at: string }) : null;
  } catch {
    return null;
  }
}
