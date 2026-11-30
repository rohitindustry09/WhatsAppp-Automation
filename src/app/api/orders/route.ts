import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

/**
 * The orders, newest first, as Shopify lists them. Read-only: nothing here can change an order.
 * Query: filter (all | cod | cod-pending), q (order number, name, phone, email or tag), payment, fulfillment, page.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const filter = params.get("filter");
  const q = (params.get("q") ?? "").trim().slice(0, 80);
  const payment = params.get("payment");
  const fulfillment = params.get("fulfillment");
  const page = Math.max(1, Number(params.get("page")) || 1);

  const where: Prisma.OrderWhereInput = {
    ...(filter === "cod-pending" ? { isCOD: true, codStatus: "PENDING" } : filter === "cod" ? { isCOD: true } : {}),
    ...(payment ? { financial: payment } : {}),
    ...(fulfillment ? { fulfillment: fulfillment === "unfulfilled" ? { in: ["UNFULFILLED", "unfulfilled", "partial"] } : fulfillment } : {}),
    ...(q
      ? {
          OR: [
            { orderNumber: { contains: q } },
            { customerName: { contains: q } },
            { customerEmail: { contains: q } },
            ...(q.replace(/\D/g, "").length >= 3 ? [{ customerPhone: { contains: q.replace(/\D/g, "") } }] : []),
            { tags: { contains: q } },
          ],
        }
      : {}),
  };

  const [orders, matching, total, codPending, codConfirmed, codCancelled, withCustomer] = await Promise.all([
    db.order.findMany({
      where,
      orderBy: [{ orderedAt: "desc" }, { createdAt: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { contact: { select: { id: true, name: true, phone: true } } },
    }),
    db.order.count({ where }),
    db.order.count(),
    db.order.count({ where: { isCOD: true, codStatus: "PENDING" } }),
    db.order.count({ where: { codStatus: "CONFIRMED" } }),
    db.order.count({ where: { codStatus: "CANCELLED" } }),
    db.order.count({ where: { OR: [{ NOT: { customerName: "" } }, { NOT: { customerPhone: "" } }] } }),
  ]);

  return NextResponse.json({
    orders,
    stats: { total, codPending, codConfirmed, codCancelled },
    page,
    pageSize: PAGE_SIZE,
    matching,
    // Shopify hides customers' names, phones and emails from an app that has no "protected customer data" access.
    // When almost none of the orders carry any, the page says how to fix it.
    customerDataHidden: total >= 5 && withCustomer / total < 0.2,
    needsReimport: total > 0 && (await db.order.count({ where: { orderedAt: null } })) / total > 0.5,
  });
}
