import Link from "next/link";
import type { CSSProperties } from "react";
import { db } from "@/lib/db";
import { notTestContact } from "@/lib/test-contact";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Slate } from "@/components/ui/Slate";

export const dynamic = "force-dynamic";

async function loadStats() {
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const [ordersToday, codPending, codConfirmed, codCancelled, needsHuman, sentToday, received, store, wa] = await Promise.all([
    db.order.count({ where: { createdAt: { gte: dayStart } } }),
    db.order.count({ where: { isCOD: true, codStatus: "PENDING" } }),
    db.order.count({ where: { codStatus: "CONFIRMED" } }),
    db.order.count({ where: { codStatus: "CANCELLED" } }),
    // The Test chat's pretend customer is left out of every number here.
    db.conversation.count({ where: { state: "NEEDS_HUMAN", contact: notTestContact } }),
    db.message.count({ where: { direction: "OUT", status: { in: ["SENT", "DELIVERED", "READ"] }, createdAt: { gte: dayStart }, conversation: { contact: notTestContact } } }),
    db.message.count({ where: { direction: "IN", createdAt: { gte: dayStart }, conversation: { contact: notTestContact } } }),
    db.shopifyStore.findFirst({ select: { domain: true } }),
    db.whatsAppAccount.findFirst({ select: { status: true } }),
  ]);
  const decided = codConfirmed + codCancelled;
  return {
    ordersToday,
    codPending,
    codConfirmed,
    codCancelled,
    needsHuman,
    sentToday,
    received,
    store,
    whatsappLinked: wa?.status === "CONNECTED",
    rate: decided ? Math.round((codConfirmed / decided) * 100) : null,
  };
}

const reveal = (i: number) => ({ "--i": i }) as CSSProperties;

export default async function OverviewPage() {
  const s = await loadStats();
  const setupDone = s.whatsappLinked && Boolean(s.store);

  return (
    <div>
      <Slate
        eyebrow={s.whatsappLinked ? "WhatsApp connected" : "Today"}
        live={s.whatsappLinked}
        title="Overview"
        lede="Orders, COD confirmations and support at a glance."
      />

      {!setupDone && (
        <div className="card card-pad mb-5 flex flex-wrap items-center justify-between gap-4" data-reveal style={reveal(0)}>
          <div className="flex items-center gap-4">
            <span className="glyph" data-tone="lime" aria-hidden="true">
              <Icon name="link" size={22} />
            </span>
            <div>
              <p className="font-semibold">Finish setup</p>
              <p className="text-sm text-sub">
                {!s.whatsappLinked && "Link WhatsApp"}
                {!s.whatsappLinked && !s.store && " and "}
                {!s.store && "connect your Shopify store"} to start receiving orders here.
              </p>
            </div>
          </div>
          <Link href="/connect" className="btn btn-primary">
            Open connections
          </Link>
        </div>
      )}

      <section aria-label="COD verification" className="grid gap-4 lg:grid-cols-[1.5fr_1fr_1fr_1fr]">
        <div className="card card-pad" data-reveal style={reveal(1)}>
          <p className="text-xs font-medium text-sub">COD confirmation rate</p>
          <p className="mt-3 text-6xl font-semibold tracking-tight">{s.rate === null ? "—" : `${s.rate}%`}</p>
          <p className="mt-1 text-sm text-sub">of answered COD orders</p>
        </div>
        <Tile i={2} icon="shield" tone="lime" label="Awaiting reply" value={s.codPending} href="/orders" />
        <Tile i={3} icon="check" tone="wa" label="Confirmed" value={s.codConfirmed} />
        <Tile i={4} icon="x" label="Cancelled" value={s.codCancelled} />
      </section>

      <section aria-label="Activity" className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile i={5} icon="orders" label="Orders today" value={s.ordersToday} href="/orders" />
        <Tile i={6} icon="send" label="Messages sent" value={s.sentToday} />
        <Tile i={7} icon="chat" label="Messages received" value={s.received} href="/inbox" />
        <Tile i={8} icon="inbox" tone={s.needsHuman > 0 ? "ink" : undefined} label="Need a human" value={s.needsHuman} href="/inbox" />
      </section>
    </div>
  );
}

function Tile({ i, icon, tone, label, value, href }: { i: number; icon: IconName; tone?: "lime" | "wa" | "ink"; label: string; value: number; href?: string }) {
  const body = (
    <div className="card card-pad h-full transition-transform duration-200 hover:-translate-y-0.5" data-reveal style={reveal(i)}>
      <span className="glyph" data-tone={tone} aria-hidden="true">
        <Icon name={icon} size={20} />
      </span>
      <p className="mt-4 text-xs font-medium text-sub">{label}</p>
      <p className="mt-1 text-3xl font-semibold tracking-tight">{value}</p>
    </div>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}
