import { NextResponse } from "next/server";
import {
  getAiProvider,
  getOpenRouterConfig,
  listFreeModels,
  setAiProvider,
  setOpenRouterKey,
  setOpenRouterModel,
  type AiProvider,
} from "@/lib/openrouter";

export const dynamic = "force-dynamic";

async function payload() {
  const [provider, or, freeModels] = await Promise.all([
    getAiProvider(),
    getOpenRouterConfig(),
    // The free-model list is nice-to-have: a failure here must not break the page.
    listFreeModels().catch(() => [] as { id: string; name: string; context: number }[]),
  ]);
  return { provider, hasKey: or.hasKey, model: or.model, freeModels };
}

/** Where the assistant runs (this computer or OpenRouter), the key status, picked model and the free models list. */
export async function GET() {
  return NextResponse.json(await payload());
}

/** Saves the provider pick, the OpenRouter key (encrypted; empty string forgets it) and/or the picked model. */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { provider?: string; apiKey?: string; model?: string };
  if (body.provider === "local" || body.provider === "openrouter") await setAiProvider(body.provider as AiProvider);
  if (typeof body.apiKey === "string") await setOpenRouterKey(body.apiKey);
  if (typeof body.model === "string") await setOpenRouterModel(body.model);
  return NextResponse.json(await payload());
}
