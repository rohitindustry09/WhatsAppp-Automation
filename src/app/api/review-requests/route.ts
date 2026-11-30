import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { emailConfigured } from "@/lib/email";
import { findCandidatesCached, reviewLinkMap, varsFor, type DeliveredMode } from "@/lib/review-requests";
import { getWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

/**
 * The customers whose order was delivered, ready to be asked for a review (read-only).
 * Query: mode (confirmed | probable), older / newer (days since the order), q, hideAsked (1), page, keys=1 (all keys).
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const days = (name: string): number | undefined => {
    const n = Number(params.get(name));
    return params.get(name) && Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
  };
  const filters = {
    mode: (params.get("mode") === "probable" ? "probable" : "confirmed") as DeliveredMode,
    olderThanDays: days("older"),
    newerThanDays: days("newer"),
    q: (params.get("q") ?? "").slice(0, 80),
    hideAsked: params.get("hideAsked") !== "0",
  };
  const { customers, ordersWithoutContact, needsReimport } = await findCandidatesCached(filters);

  // Everyone matching (for "select all"): who they are and what they can be reached on.
  if (params.get("keys") === "1") return NextResponse.json({ people: customers.map((c) => ({ key: c.key, phone: Boolean(c.phone), email: Boolean(c.email), optedOut: c.optedOut })) });

  const page = Math.max(1, Number(params.get("page")) || 1);
  const shown = customers.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const workspace = await getWorkspace();
  const links = await reviewLinkMap([...new Set(shown.flatMap((c) => c.orders.flatMap((o) => o.products)))]);

  const [queued, sent, failed] = await Promise.all([db.emailJob.count({ where: { status: "QUEUED" } }), db.emailJob.count({ where: { status: "SENT" } }), db.emailJob.count({ where: { status: "FAILED" } })]);
  const totalOrders = await db.order.count();
  const withCustomer = await db.order.count({ where: { OR: [{ NOT: { customerPhone: "" } }, { NOT: { customerEmail: "" } }] } });

  return NextResponse.json({
    customers: shown.map((c) => {
      const vars = varsFor(c, links, workspace.name);
      return {
        key: c.key,
        name: c.name,
        firstName: c.firstName,
        phone: c.phone,
        email: c.email,
        askedWhatsApp: c.askedWhatsApp,
        askedEmail: c.askedEmail,
        optedOut: c.optedOut,
        orderCount: c.orders.length,
        latestOrder: c.orders[0]?.number ?? "",
        latestDate: c.orders[0]?.orderedAt ?? null,
        delivery: c.orders[0]?.delivery ?? "",
        products: vars.products,
        links: vars.links,
      };
    }),
    total: customers.length,
    withPhone: customers.filter((c) => c.phone).length,
    withEmail: customers.filter((c) => c.email).length,
    ordersWithoutContact,
    needsReimport,
    customerDataHidden: totalOrders >= 5 && withCustomer / totalOrders < 0.2,
    page,
    pageSize: PAGE_SIZE,
    storeName: workspace.name,
    emailConfigured: emailConfigured(),
    emailQueue: { queued, sent, failed },
  });
}
