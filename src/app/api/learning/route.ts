import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { analyze, dismissSuggestion, saveApproved, validateAnswer } from "@/lib/learning";

export const dynamic = "force-dynamic";

/** The Learning page: how the assistant is doing, what it could not answer, and everything the team has taught it. */
export async function GET() {
  const [analysis, approved] = await Promise.all([
    analyze(30),
    db.learnedAnswer.findMany({ where: { status: "APPROVED" }, orderBy: { updatedAt: "desc" }, take: 300 }),
  ]);
  return NextResponse.json({
    analysis,
    approved: approved.map((a) => ({ id: a.id, question: a.question, answer: a.answer, source: a.source, uses: a.uses, updatedAt: a.updatedAt.toISOString() })),
  });
}

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), question: z.string(), answer: z.string(), source: z.enum(["TEAM_REPLY", "WRITTEN", "CORRECTION"]), turnId: z.string().nullish() }),
  z.object({ action: z.literal("dismiss"), turnId: z.string().min(1) }),
  z.object({ action: z.literal("edit"), id: z.string().min(1), question: z.string(), answer: z.string() }),
  z.object({ action: z.literal("delete"), id: z.string().min(1) }),
]);

export async function POST(request: Request) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  const body = parsed.data;

  if (body.action === "dismiss") {
    await dismissSuggestion(body.turnId);
    return NextResponse.json({ ok: true });
  }
  if (body.action === "delete") {
    await db.learnedAnswer.deleteMany({ where: { id: body.id } });
    return NextResponse.json({ ok: true });
  }

  const problem = validateAnswer(body.question, body.answer);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  if (body.action === "edit") {
    const result = await db.learnedAnswer.updateMany({ where: { id: body.id, status: "APPROVED" }, data: { question: body.question.trim(), answer: body.answer.trim() } });
    return result.count ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  await saveApproved({ question: body.question, answer: body.answer, source: body.source, turnId: body.turnId ?? null });
  return NextResponse.json({ ok: true });
}
