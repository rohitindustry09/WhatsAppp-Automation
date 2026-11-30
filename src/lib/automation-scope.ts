/**
 * Who the automation talks to. By default everyone. While the team is testing, it can be limited to a list of numbers:
 * only those numbers get bot replies, order messages, reminders and campaigns; every other number is left alone (their
 * messages still arrive on the dashboard for a person to answer). People typing in the dashboard are never limited.
 */
import { db } from "./db";
import { normalizePhone } from "./phone";
import { isTestContact } from "./test-contact";

const KEY = "automation_scope";

export interface AutomationScope {
  mode: "all" | "listed";
  /** Digits with country code */
  numbers: string[];
}

const DEFAULT_SCOPE: AutomationScope = { mode: "all", numbers: [] };

/** The last ten digits: the same person whether written +91 98765 43210, 098765 43210 or 9876543210. */
const tail = (phone: string): string => phone.replace(/\D/g, "").slice(-10);

export async function getScope(): Promise<AutomationScope> {
  const row = await db.setting.findUnique({ where: { key: KEY } });
  if (!row) return DEFAULT_SCOPE;
  try {
    const value = JSON.parse(row.value) as Partial<AutomationScope>;
    return { mode: value.mode === "listed" ? "listed" : "all", numbers: Array.isArray(value.numbers) ? value.numbers.filter((n) => typeof n === "string") : [] };
  } catch {
    return DEFAULT_SCOPE;
  }
}

/** Saves the scope. Numbers are cleaned; the ones that are not phone numbers are returned so they can be shown. */
export async function setScope(mode: "all" | "listed", raw: string[]): Promise<{ scope: AutomationScope; rejected: string[] }> {
  const numbers: string[] = [];
  const rejected: string[] = [];
  for (const entry of raw.map((r) => r.trim()).filter(Boolean)) {
    const phone = normalizePhone(entry);
    if (!phone) rejected.push(entry);
    else if (!numbers.some((n) => tail(n) === tail(phone))) numbers.push(phone);
  }
  const scope: AutomationScope = { mode, numbers };
  await db.setting.upsert({ where: { key: KEY }, update: { value: JSON.stringify(scope) }, create: { key: KEY, value: JSON.stringify(scope) } });
  return { scope, rejected };
}

/** May the automation talk to this number? */
export async function isAutomated(phone: string): Promise<boolean> {
  if (isTestContact(phone)) return true; // the dashboard's Test chat never reaches WhatsApp
  const scope = await getScope();
  return scope.mode === "all" || scope.numbers.some((n) => tail(n) === tail(phone));
}
