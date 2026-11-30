import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function GET() {
  const workspace = await getWorkspace();
  const automations = await db.automation.findMany({
    where: { workspaceId: workspace.id },
    orderBy: { key: "asc" },
    include: { _count: { select: { logs: true } } },
  });
  return NextResponse.json({ automations });
}

const patchSchema = z.object({
  key: z.string().min(1),
  enabled: z.boolean().optional(),
  template: z.string().trim().min(1).max(2000).optional(),
  delayMinutes: z.number().int().min(0).max(60 * 24 * 180).optional(),
  codOnly: z.boolean().optional(),
});

export async function PATCH(request: Request) {
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });

  const { key, ...data } = parsed.data;
  const workspace = await getWorkspace();
  const updated = await db.automation.update({ where: { workspaceId_key: { workspaceId: workspace.id, key } }, data });
  return NextResponse.json({ automation: updated });
}
