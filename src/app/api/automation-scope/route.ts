import { NextResponse } from "next/server";
import { z } from "zod";
import { getScope, setScope } from "@/lib/automation-scope";
import { normalizePhone } from "@/lib/phone";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await getScope());
}

const schema = z.object({ mode: z.enum(["all", "listed"]), numbers: z.array(z.string().max(40)).max(200) });

/** Who the automation talks to: everyone, or only the numbers listed (for testing with the team). */
export async function PUT(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  // An empty list would silence everyone: refused instead of saved by accident.
  if (parsed.data.mode === "listed" && !parsed.data.numbers.some((n) => normalizePhone(n))) {
    return NextResponse.json({ error: "Add at least one valid phone number, or choose all numbers." }, { status: 400 });
  }
  const { scope, rejected } = await setScope(parsed.data.mode, parsed.data.numbers);
  return NextResponse.json({ ...scope, rejected });
}
