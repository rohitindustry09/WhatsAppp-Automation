"use client";

import { useState } from "react";
import { EmptyPanel } from "@/components/ui/EmptyPanel";
import { RowsSkeleton } from "@/components/ui/Skeletons";
import { Slate } from "@/components/ui/Slate";
import { Tabs } from "@/components/ui/Tabs";
import { useApi } from "@/lib/use-api";
import { formatAddress, formatItems, type Address, type OrderItem } from "@/lib/template";

interface OrderRow {
  id: string;
  orderNumber: string;
  total: string;
  currency: string;
  itemsJson: string;
  addressJson: string;
  isCOD: boolean;
  codStatus: string;
  fulfillment: string;
  createdAt: string;
  contact: { name: string | null; phone: string } | null;
}

type Filter = "all" | "cod" | "cod-pending";

const COD_TONE: Record<string, string> = { PENDING: "warn", CONFIRMED: "good", CANCELLED: "bad" };

export default function OrdersPage() {
  const [filter, setFilter] = useState<Filter>("all");
  // Read-only: this page only lists orders. Nothing here confirms, cancels or edits an order.
  const { data } = useApi<{ orders: OrderRow[]; stats: Record<string, number> }>(`/api/orders?filter=${filter}`, 5000);

  const stats = data?.stats;

  return (
    <div>
      <Slate eyebrow={`${stats?.total ?? 0} synced`} title="Orders & COD" lede="Every order from Shopify, with its COD confirmation status. Customers confirm by replying on WhatsApp." />

      <div className="mb-4">
        <Tabs<Filter>
          label="Order filter"
          value={filter}
          onChange={setFilter}
          tabs={[
            { id: "all", label: "All orders", count: stats?.total },
            { id: "cod", label: "COD" },
            { id: "cod-pending", label: "Awaiting reply", count: stats?.codPending },
          ]}
        />
      </div>

      <div className="card" data-reveal>
        {!data ? (
          <RowsSkeleton />
        ) : data.orders.length === 0 ? (
          <EmptyPanel icon="orders" heading="No orders here yet">
            Connect Shopify and import your orders, or wait for the next one. New orders appear automatically.
          </EmptyPanel>
        ) : (
          <ul className="rows">
            {data?.orders.map((o) => (
              <li key={o.id}>
                <div className="row">
                  <div className="min-w-0">
                    <p className="row-name">
                      {o.orderNumber} <span className="font-normal text-sub">· {o.contact?.name ?? "No name"}</span>
                    </p>
                    <p className="row-meta truncate">
                      {formatItems(JSON.parse(o.itemsJson) as OrderItem[])} · {formatAddress(JSON.parse(o.addressJson) as Address) || "No address"}
                    </p>
                    <p className="row-meta">
                      {o.contact ? `+${o.contact.phone}` : "No phone"} · {new Date(o.createdAt).toLocaleDateString()} · {o.fulfillment.toLowerCase()}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <span className="mr-1 text-sm font-semibold">
                      {o.currency} {o.total}
                    </span>
                    {o.isCOD ? (
                      <span className="tag" data-tone={COD_TONE[o.codStatus]}>
                        COD · {o.codStatus.toLowerCase()}
                      </span>
                    ) : (
                      <span className="tag">Prepaid</span>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
