import type { ShopifyStore } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getActiveStore } from "@/lib/active-store";
import { encrypt } from "@/lib/crypto";
import { shopifyFetch } from "@/lib/shopify";
import { getImportProgress, startImport } from "@/lib/shopify-import";
import { getWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

/** The active store (the one connected most recently) and the older connections that are kept but not used. */
export async function GET() {
  const active = await getActiveStore();
  if (!active) return NextResponse.json({ store: null, others: [], import: getImportProgress() });

  const [store, others] = await Promise.all([
    db.shopifyStore.findUniqueOrThrow({
      where: { id: active.id },
      select: { domain: true, lastSyncAt: true, _count: { select: { orders: true, products: true } } },
    }),
    db.shopifyStore.findMany({ where: { id: { not: active.id } }, orderBy: { createdAt: "desc" }, select: { domain: true } }),
  ]);
  return NextResponse.json({ store, others: others.map((o) => o.domain), import: getImportProgress() });
}

// Only *.myshopify.com hosts: the domain is used to build outbound request URLs (SSRF guard).
const connectSchema = z.object({
  domain: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/, "Use your *.myshopify.com domain"),
  accessToken: z.string().trim().min(10).max(200),
});

/**
 * Connects a store and makes it the active one. The token is checked with Shopify BEFORE anything is saved, so a
 * wrong token can never overwrite a working connection.
 */
export async function POST(request: Request) {
  const parsed = connectSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });

  const { domain } = parsed.data;
  const accessToken = encrypt(parsed.data.accessToken);

  try {
    await shopifyFetch({ domain, accessToken } as ShopifyStore, "shop.json");
  } catch {
    return NextResponse.json({ error: "Shopify rejected that token. Check the domain and Admin API access token." }, { status: 400 });
  }

  const workspace = await getWorkspace();
  // createdAt is set to now on purpose: the most recently connected store is the active one, so reconnecting
  // an older store brings it back into use.
  await db.shopifyStore.upsert({
    where: { workspaceId_domain: { workspaceId: workspace.id, domain } },
    update: { accessToken, createdAt: new Date() },
    create: { workspaceId: workspace.id, domain, accessToken },
  });
  return NextResponse.json({ ok: true, domain });
}

const importSchema = z.object({ mode: z.enum(["full", "changes"]).default("full") });

/**
 * Starts importing the active store into the local database and returns at once; GET reports the progress.
 * full = every product and every order; changes = only what changed since the last import.
 * Safe to re-run (everything is upserted), and one import runs at a time.
 */
export async function PUT(request: Request) {
  const store = await getActiveStore();
  if (!store) return NextResponse.json({ error: "Connect a store first" }, { status: 400 });
  const parsed = importSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Unknown import mode" }, { status: 400 });

  try {
    return NextResponse.json({ import: startImport(store, parsed.data.mode) }, { status: 202 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not start the import" }, { status: 409 });
  }
}
