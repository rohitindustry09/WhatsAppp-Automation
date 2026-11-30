/**
 * Sending email (review requests). Uses any SMTP account: set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and
 * SMTP_FROM ("Your Store <hello@yourstore.com>") in the environment. Without them, email is simply unavailable and the
 * page says so. Emails go out a few seconds apart from the worker, within a daily limit (EMAIL_DAILY_CAP, 300).
 */
import nodemailer, { type Transporter } from "nodemailer";
import { db } from "./db";

export const emailConfigured = (env: Record<string, string | undefined> = process.env): boolean => Boolean(env.SMTP_HOST && env.SMTP_FROM);

export const emailDailyCap = (env: Record<string, string | undefined> = process.env): number => {
  const n = Number(env.EMAIL_DAILY_CAP);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 300;
};

let transporter: Transporter | null = null;
function transport(): Transporter {
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT) || 587;
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      ...(process.env.SMTP_USER ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? "" } } : {}),
    });
  }
  return transporter;
}

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The same text as a simple web page: line breaks kept, links clickable. */
export function textToHtml(text: string): string {
  const withLinks = escapeHtml(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#111">${withLinks.replace(/\n/g, "<br>")}</div>`;
}

export async function sendEmail(to: string, subject: string, text: string): Promise<void> {
  await transport().sendMail({ from: process.env.SMTP_FROM, to, subject, text, html: textToHtml(text) });
}

const startOfToday = (now: Date): Date => {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
};

/** Sends one due email (called every few seconds by the worker). Returns true when it did something. */
export async function drainOneEmail(now: Date = new Date()): Promise<boolean> {
  if (!emailConfigured()) return false;
  const job = await db.emailJob.findFirst({ where: { status: "QUEUED", sendAfter: { lte: now } }, orderBy: { sendAfter: "asc" } });
  if (!job) return false;
  if ((await db.emailJob.count({ where: { status: "SENT", sentAt: { gte: startOfToday(now) } } })) >= emailDailyCap()) {
    // Over today's limit: it goes out tomorrow morning instead.
    const next = new Date(now);
    next.setDate(next.getDate() + 1);
    next.setHours(10, 0, 0, 0);
    await db.emailJob.update({ where: { id: job.id }, data: { sendAfter: next } });
    return true;
  }
  try {
    await sendEmail(job.toEmail, job.subject, job.body);
    await db.emailJob.update({ where: { id: job.id }, data: { status: "SENT", sentAt: new Date(), error: null } });
  } catch (err) {
    await db.emailJob.update({ where: { id: job.id }, data: { status: "FAILED", error: err instanceof Error ? err.message.slice(0, 300) : "failed" } });
  }
  return true;
}
