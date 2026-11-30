import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const filter = new URL(request.url).searchParams.get("filter");
  const where = filter === "cod-pending" ? { isCOD: true, codStatus: "PENDING" } : filter === "cod" ? { isCOD: true } : {};

  const orders = await db.order.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { contact: { select: { id: true, name: true, phone: true } } },
  });
  const stats = {
    total: await db.order.count(),
    codPending: await db.order.count({ where: { isCOD: true, codStatus: "PENDING" } }),
    codConfirmed: await db.order.count({ where: { codStatus: "CONFIRMED" } }),
    codCancelled: await db.order.count({ where: { codStatus: "CANCELLED" } }),
  };
  return NextResponse.json({ orders, stats });
}
