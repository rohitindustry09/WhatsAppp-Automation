import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { normalizePhone } from "@/lib/phone";
import { notTestContact } from "@/lib/test-contact";
import { getWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get("q")?.trim();
  const contacts = await db.contact.findMany({
    where: { ...notTestContact, ...(q ? { OR: [{ name: { contains: q } }, { phone: { contains: q.replace(/\D/g, "") || q } }] } : {}) },
    orderBy: { createdAt: "desc" },
    take: 500,
    include: { _count: { select: { orders: true } } },
  });
  return NextResponse.json({ contacts });
}

const createSchema = z.object({
  contacts: z.array(z.object({ phone: z.string().min(5).max(20), name: z.string().max(100).optional() })).min(1).max(5000),
});

/** Add or import contacts (manual entry or pasted CSV rows). Invalid numbers are reported back. */
export async function POST(request: Request) {
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });

  const workspace = await getWorkspace();
  let added = 0;
  const invalid: string[] = [];
  for (const c of parsed.data.contacts) {
    const phone = normalizePhone(c.phone);
    if (!phone) {
      invalid.push(c.phone);
      continue;
    }
    await db.contact.upsert({
      where: { workspaceId_phone: { workspaceId: workspace.id, phone } },
      update: c.name ? { name: c.name } : {},
      create: { workspaceId: workspace.id, phone, name: c.name ?? null },
    });
    added++;
  }
  return NextResponse.json({ added, invalid });
}
