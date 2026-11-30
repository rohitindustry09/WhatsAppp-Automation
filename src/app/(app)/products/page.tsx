"use client";

import { useState, type CSSProperties } from "react";
import Link from "next/link";
import { EmptyPanel } from "@/components/ui/EmptyPanel";
import { Icon } from "@/components/ui/Icon";
import { GridSkeleton } from "@/components/ui/Skeletons";
import { Slate } from "@/components/ui/Slate";
import { sendJson, useApi } from "@/lib/use-api";

interface ProductRow {
  id: string;
  title: string;
  price: string;
  imageUrl: string | null;
  inStock: boolean;
}
interface ContactRow {
  id: string;
  name: string | null;
  phone: string;
}

export default function ProductsPage() {
  const [q, setQ] = useState("");
  const products = useApi<{ products: ProductRow[] }>(`/api/products?q=${encodeURIComponent(q)}`);
  const contacts = useApi<{ contacts: ContactRow[] }>("/api/contacts");
  const [picked, setPicked] = useState<ProductRow | null>(null);
  const [contactId, setContactId] = useState("");
  const [note, setNote] = useState("");
  const [notice, setNotice] = useState("");

  async function send() {
    if (!picked || !contactId) return;
    const { ok, data } = await sendJson("/api/products", "POST", { productId: picked.id, contactId, message: note || undefined });
    setNotice(ok ? "Product card queued." : String(data.error ?? "Failed"));
    if (ok) setPicked(null);
  }

  const list = products.data?.products;

  return (
    <div>
      <Slate eyebrow="Synced from Shopify" title="Catalogue" lede="Send any product into a customer's chat as a card with its photo, price and link." />

      <input className="input mb-4 max-w-sm" placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search products" />

      {notice && (
        <p role="status" className="mb-3 text-sm">
          {notice}
        </p>
      )}

      {!list ? (
        <GridSkeleton />
      ) : list.length === 0 ? (
        <div className="card" data-reveal>
          <EmptyPanel
            icon="box"
            heading="No products yet"
            action={
              <Link href="/connect" className="btn btn-primary">
                Import from Shopify
              </Link>
            }
          >
            Connect your store and import your catalogue to start sharing products on WhatsApp.
          </EmptyPanel>
        </div>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {list?.map((p, i) => (
            <li key={p.id} className="card overflow-hidden" data-reveal style={{ "--i": Math.min(i, 8) } as CSSProperties}>
              <div className="aspect-square overflow-hidden">
                {p.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.imageUrl} alt={p.title} className="h-full w-full object-cover transition-transform duration-500 hover:scale-105" loading="lazy" />
                ) : (
                  <div className="ph" aria-hidden="true">
                    <Icon name="box" size={36} />
                  </div>
                )}
              </div>
              <div className="space-y-2 p-4">
                <p className="line-clamp-2 text-sm font-semibold">{p.title}</p>
                <p className="flex items-center gap-2 text-sm text-sub">
                  ₹{p.price} {!p.inStock && <span className="tag" data-tone="bad">out of stock</span>}
                </p>
                <button
                  className="btn w-full"
                  disabled={!p.inStock}
                  onClick={() => {
                    setPicked(p);
                    setNotice("");
                  }}
                >
                  Send in chat
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {picked && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Send product"
          className="dialog-backdrop"
          onMouseDown={() => setPicked(null)}
          onKeyDown={(e) => e.key === "Escape" && setPicked(null)}
        >
          <div className="card card-pad dialog w-full max-w-md space-y-4" onMouseDown={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-semibold">Send “{picked.title}”</h2>
            <select className="input" value={contactId} onChange={(e) => setContactId(e.target.value)} aria-label="Customer">
              <option value="">Choose customer…</option>
              {contacts.data?.contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name ?? "—"} (+{c.phone})
                </option>
              ))}
            </select>
            <input className="input" placeholder="Optional note (e.g. “Back in stock!”)" value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="flex justify-end gap-2">
              <button className="btn btn-quiet" onClick={() => setPicked(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" disabled={!contactId} onClick={send}>
                Send
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
