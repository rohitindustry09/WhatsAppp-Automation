"use client";

import { useState } from "react";
import { EmptyPanel } from "@/components/ui/EmptyPanel";
import { RowsSkeleton } from "@/components/ui/Skeletons";
import { Slate } from "@/components/ui/Slate";
import { Tabs } from "@/components/ui/Tabs";
import { useApi } from "@/lib/use-api";
import type { OrderItem } from "@/lib/template";

interface OrderRow {
  id: string;
  orderNumber: string;
  total: string;
  currency: string;
  itemsJson: string;
  isCOD: boolean;
  codStatus: string;
  fulfillment: string;
  financial: string;
  orderedAt: string | null;
  createdAt: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  tags: string;
  deliveryStatus: string;
  contact: { name: string | null; phone: string } | null;
}

interface OrdersResponse {
  orders: OrderRow[];
  stats: Record<string, number>;
  page: number;
  pageSize: number;
  matching: number;
  customerDataHidden: boolean;
  needsReimport: boolean;
}

type Filter = "all" | "cod" | "cod-pending";

const PAYMENT: Record<string, [string, string]> = {
  paid: ["Paid", ""],
  pending: ["Payment pending", "warn"],
  authorized: ["Authorized", ""],
  partially_paid: ["Partially paid", "warn"],
  refunded: ["Refunded", ""],
  partially_refunded: ["Partially refunded", ""],
  voided: ["Voided", ""],
};
const DELIVERY: Record<string, [string, string]> = {
  delivered: ["Delivered", "good"],
  in_transit: ["In transit", "info"],
  out_for_delivery: ["Out for delivery", "info"],
  tracking_added: ["Tracking added", ""],
  attempted_delivery: ["Delivery attempted", "warn"],
  failure: ["Delivery failed", "bad"],
  ready_for_pickup: ["Ready for pickup", "info"],
  confirmed: ["Confirmed", ""],
  label_printed: ["Label printed", ""],
  label_purchased: ["Label purchased", ""],
  picked_up: ["Picked up", ""],
};
const COD_TONE: Record<string, string> = { PENDING: "warn", CONFIRMED: "good", CANCELLED: "bad" };

const label = (value: string) => value.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** "Friday at 8:02 pm" within the last week, "Nov 23 at 11:16 am" before that (the way Shopify writes it). */
function whenText(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).toLowerCase();
  const days = (Date.now() - d.getTime()) / 86_400_000;
  const day = days < 6 ? d.toLocaleDateString([], { weekday: "long" }) : d.toLocaleDateString([], { month: "short", day: "numeric", year: days > 300 ? "numeric" : undefined });
  return `${day} at ${time}`;
}

function money(currency: string, total: string): string {
  const n = Number(total);
  return Number.isFinite(n) ? new Intl.NumberFormat("en-IN", { style: "currency", currency: currency || "INR" }).format(n) : `${currency} ${total}`;
}

function itemCount(json: string): number {
  try {
    return (JSON.parse(json) as OrderItem[]).reduce((sum, i) => sum + (i.qty || 0), 0);
  } catch {
    return 0;
  }
}

export default function OrdersPage() {
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [payment, setPayment] = useState("");
  const [fulfillment, setFulfillment] = useState("");
  const [page, setPage] = useState(1);
  // Read-only: this page only lists orders. Nothing here confirms, cancels or edits an order.
  const query = `/api/orders?filter=${filter}&q=${encodeURIComponent(q)}&payment=${payment}&fulfillment=${fulfillment}&page=${page}`;
  const { data } = useApi<OrdersResponse>(query, 30000);
  const stats = data?.stats;
  const pages = data ? Math.max(1, Math.ceil(data.matching / data.pageSize)) : 1;
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };

  return (
    <div>
      <Slate eyebrow={`${stats?.total ?? 0} orders`} title="Orders" lede="Your Shopify orders, newest first, as Shopify shows them. This page only reads: nothing here changes an order." />

      {data?.customerDataHidden && (
        <p className="mb-4 rounded-xl p-3 text-sm" style={{ background: "var(--amber-soft)" }} role="status">
          Shopify is hiding customers&apos; names, phone numbers and emails from this app, so they show empty here. In Shopify go to <strong>Settings → Apps and sales channels → Develop apps → your app → Configuration → Protected customer data access</strong>, turn on <strong>Name, Email, Phone and Address</strong>, save, then press <strong>Import everything</strong> on the Connections page.
        </p>
      )}
      {data?.needsReimport && !data.customerDataHidden && (
        <p className="mb-4 rounded-xl p-3 text-sm" style={{ background: "var(--lav-soft)" }} role="status">
          These orders were saved before order dates and delivery status were kept. Press <strong>Import everything</strong> on the Connections page once to bring them in line with Shopify.
        </p>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs<Filter>
          label="Order filter"
          value={filter}
          onChange={reset(setFilter)}
          tabs={[
            { id: "all", label: "All", count: stats?.total },
            { id: "cod", label: "COD" },
            { id: "cod-pending", label: "COD awaiting reply", count: stats?.codPending },
          ]}
        />
        <input className="input min-w-56 flex-1" placeholder="Search order, name, phone, email or tag" value={q} onChange={(e) => reset(setQ)(e.target.value)} aria-label="Search orders" />
        <select className="input w-auto" value={payment} onChange={(e) => reset(setPayment)(e.target.value)} aria-label="Payment status">
          <option value="">Any payment</option>
          <option value="paid">Paid</option>
          <option value="pending">Payment pending</option>
          <option value="refunded">Refunded</option>
          <option value="voided">Voided</option>
        </select>
        <select className="input w-auto" value={fulfillment} onChange={(e) => reset(setFulfillment)(e.target.value)} aria-label="Fulfillment status">
          <option value="">Any fulfillment</option>
          <option value="fulfilled">Fulfilled</option>
          <option value="unfulfilled">Unfulfilled</option>
        </select>
      </div>

      <div className="card overflow-hidden" data-reveal>
        {!data ? (
          <RowsSkeleton />
        ) : data.orders.length === 0 ? (
          <EmptyPanel icon="orders" heading="No orders here">
            Nothing matches. Connect Shopify and import your orders, or clear the search and filters.
          </EmptyPanel>
        ) : (
          <div className="overflow-x-auto">
            <table className="orders-table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Date</th>
                  <th>Customer</th>
                  <th className="num">Total</th>
                  <th>Payment</th>
                  <th>Fulfillment</th>
                  <th>Items</th>
                  <th>Delivery</th>
                  <th>Tags</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((o) => {
                  const [payLabel, payTone] = PAYMENT[o.financial] ?? [label(o.financial), ""];
                  const [delLabel, delTone] = DELIVERY[o.deliveryStatus] ?? [label(o.deliveryStatus), ""];
                  const fulfilled = o.fulfillment.toLowerCase() === "fulfilled";
                  const phone = o.customerPhone || o.contact?.phone || "";
                  const items = itemCount(o.itemsJson);
                  const voided = o.financial === "voided" && items === 0;
                  return (
                    <tr key={o.id} className={voided ? "is-void" : undefined}>
                      <td className="font-semibold">{o.orderNumber}</td>
                      <td className="whitespace-nowrap">{whenText(o.orderedAt ?? o.createdAt)}</td>
                      <td>
                        <div>{o.customerName || o.contact?.name || <span className="text-sub">No name</span>}</div>
                        <div className="text-xs text-sub">{phone ? `+${phone}` : "No phone"}</div>
                      </td>
                      <td className="num whitespace-nowrap">{money(o.currency, o.total)}</td>
                      <td>
                        <span className="tag" data-tone={payTone || undefined}>
                          {payLabel}
                        </span>
                      </td>
                      <td>
                        <span className="tag" data-tone={fulfilled ? undefined : "warn"}>
                          {fulfilled ? "Fulfilled" : label(o.fulfillment.toLowerCase())}
                        </span>
                      </td>
                      <td className="whitespace-nowrap">{items} {items === 1 ? "item" : "items"}</td>
                      <td>{o.deliveryStatus ? <span className="tag" data-tone={delTone || undefined}>{delLabel}</span> : null}</td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {o.isCOD && (
                            <span className="tag" data-tone={COD_TONE[o.codStatus]}>
                              COD · {o.codStatus.toLowerCase()}
                            </span>
                          )}
                          {o.tags
                            .split(",")
                            .map((t) => t.trim())
                            .filter(Boolean)
                            .slice(0, 4)
                            .map((t) => (
                              <span key={t} className="tag">
                                {t}
                              </span>
                            ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {data && data.matching > data.pageSize && (
        <div className="mt-4 flex items-center justify-center gap-3 text-sm">
          <button className="btn btn-quiet" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <span>
            Page {page} of {pages} · {data.matching} orders
          </span>
          <button className="btn btn-quiet" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next
          </button>
        </div>
      )}
    </div>
  );
}
