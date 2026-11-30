const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const daysAgo = (n: number, from: Date) => new Date(from.getFullYear(), from.getMonth(), from.getDate() - n);

/** Time on the chat list: the clock for today, "Yesterday", otherwise the date (like WhatsApp). */
export function listTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (sameDay(d, daysAgo(1, now))) return "Yesterday";
  return d.toLocaleDateString([], { day: "2-digit", month: "2-digit", year: "2-digit" });
}

/** The pill that separates days inside a chat. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return "Today";
  if (sameDay(d, daysAgo(1, now))) return "Yesterday";
  return d.toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
}

/** Stable key for "which day is this message on". */
export const dayKey = (iso: string): string => new Date(iso).toDateString();

export const clock = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
