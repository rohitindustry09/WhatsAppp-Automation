import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyShopifyHmac } from "@/lib/crypto";
import { runOrderAutomation } from "@/lib/automations";
import { upsertOrder, type ShopifyOrderPayload } from "@/lib/shopify";

export async function POST(request: Request) {
  const raw = await request.text();
  const secret = process.env.SHOPIFY_WEBHOOK_SECRET ?? "";

  if (!verifyShopifyHmac(raw, request.headers.get("x-shopify-hmac-sha256"), secret)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const webhookId = request.headers.get("x-shopify-webhook-id");
  const topic = request.headers.get("x-shopify-topic") ?? "";
  const domain = request.headers.get("x-shopify-shop-domain") ?? "";
  if (!webhookId) return NextResponse.json({ error: "Missing webhook id" }, { status: 400 });

  // Idempotency: Shopify retries deliveries, so a duplicate id is acknowledged and ignored.
  try {
    await db.webhookEvent.create({ data: { id: webhookId, topic } });
  } catch {
    return NextResponse.json({ ok: true, duplicate: true });
  }

  const store = await db.shopifyStore.findFirst({ where: { domain } });
  if (!store) return NextResponse.json({ ok: true, ignored: "unknown store" });

  const payload = JSON.parse(raw) as ShopifyOrderPayload & { order_id?: number; tracking_number?: string; tracking_url?: string };

  if (topic === "orders/create" || topic === "orders/updated" || topic === "orders/cancelled" || topic === "orders/fulfilled") {
    const { order, isNew } = await upsertOrder(store, payload);

    if (isNew && topic === "orders/create") {
      await runOrderAutomation(order.id, "order_created");
      await runOrderAutomation(order.id, "cod_confirm");
    }
    if (topic === "orders/cancelled") {
      await db.order.update({ where: { id: order.id }, data: { codStatus: order.isCOD ? "CANCELLED" : order.codStatus } });
      await runOrderAutomation(order.id, "order_cancelled");
    }
  }

  if (topic === "fulfillments/create" || topic === "fulfillments/update") {
    const order = await db.order.findUnique({
      where: { storeId_shopifyId: { storeId: store.id, shopifyId: String(payload.order_id) } },
    });
    if (order) {
      await db.order.update({
        where: { id: order.id },
        data: { fulfillment: "fulfilled", trackingNo: payload.tracking_number ?? null, trackingUrl: payload.tracking_url ?? null },
      });
      await runOrderAutomation(order.id, "order_fulfilled");
    }
  }

  return NextResponse.json({ ok: true });
}
