import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getActiveStore } from "@/lib/active-store";
import { enqueueMessage } from "@/lib/outbox";
import { productUrl } from "@/lib/store-url";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get("q")?.trim();
  const store = await getActiveStore();
  if (!store) return NextResponse.json({ products: [] });
  const products = await db.product.findMany({
    where: { storeId: store.id, ...(q ? { title: { contains: q } } : {}) },
    orderBy: { title: "asc" },
    take: 200,
  });
  return NextResponse.json({ products });
}

const sendSchema = z.object({
  productId: z.string(),
  contactId: z.string(),
  message: z.string().trim().max(1000).optional(),
});

/** Send a product card (image + title + price + link) into a customer's chat. */
export async function POST(request: Request) {
  const parsed = sendSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });

  const product = await db.product.findUnique({ where: { id: parsed.data.productId } });
  if (!product) return NextResponse.json({ error: "Product not found" }, { status: 404 });
  if (!product.inStock) return NextResponse.json({ error: "Product is out of stock" }, { status: 409 });

  // The link uses the store's real website address, not its *.myshopify.com one.
  const link = await productUrl(product.handle);
  const lines = [parsed.data.message, `*${product.title}*`, `₹${product.price}`, link].filter(Boolean);

  await enqueueMessage({ contactId: parsed.data.contactId, body: lines.join("\n"), mediaUrl: product.imageUrl, source: "agent" });
  return NextResponse.json({ ok: true });
}
