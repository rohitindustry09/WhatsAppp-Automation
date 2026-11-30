import { db } from "./db";
import { enqueueMessage } from "./outbox";
import { cancelShopifyOrder, tagOrder } from "./shopify";

export type CodAction = "CONFIRM" | "CANCEL";

/**
 * Applies a COD decision locally and mirrors it to Shopify.
 * Shopify failures are logged but never block the customer's reply.
 */
export async function applyCodDecision(orderId: string, action: CodAction, via: "customer" | "agent") {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { contact: true } });
  if (!order || order.codStatus !== "PENDING") return null;

  const codStatus = action === "CONFIRM" ? "CONFIRMED" : "CANCELLED";
  await db.order.update({ where: { id: orderId }, data: { codStatus } });

  try {
    await tagOrder(
      order.storeId,
      order.shopifyId,
      action === "CONFIRM" ? "cod-confirmed" : "cod-cancelled",
      `COD ${codStatus.toLowerCase()} by ${via} via WhatsApp`,
    );
    if (action === "CANCEL") await cancelShopifyOrder(order.storeId, order.shopifyId);
  } catch (err) {
    console.error(`[cod] Shopify write-back failed for ${order.orderNumber}:`, err);
  }

  if (via === "agent" && order.contact) {
    await enqueueMessage({
      contactId: order.contact.id,
      body:
        action === "CONFIRM"
          ? `Thanks! Order ${order.orderNumber} is confirmed and will ship soon. 🙌`
          : `Order ${order.orderNumber} has been cancelled as requested.`,
      source: "bot",
    });
  }
  return codStatus;
}
