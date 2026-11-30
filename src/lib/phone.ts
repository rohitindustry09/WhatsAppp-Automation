/**
 * Normalise a phone number to digits-only E.164 (no "+"), e.g. "98765 43210" -> "919876543210".
 * Returns null when the result cannot be a valid number.
 */
export function normalizePhone(raw: string | null | undefined, defaultCc = process.env.DEFAULT_COUNTRY_CODE ?? "91"): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("00")) digits = digits.slice(2);
  else if (digits.startsWith("0")) digits = defaultCc + digits.slice(1);
  else if (digits.length <= 10) digits = defaultCc + digits;
  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

export const toJid = (phone: string) => `${phone}@s.whatsapp.net`;

export const fromJid = (jid: string) => jid.split("@")[0].split(":")[0];
