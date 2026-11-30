// Muted, dark enough for white initials to stay readable (like WhatsApp's default avatars).
const COLORS = ["#008069", "#1f7aa8", "#8a4fc4", "#c2503b", "#a8730f", "#b83c78", "#2a7f74", "#4f5fc4"];

/** A stable colour for one person, so a chat keeps its avatar colour everywhere. */
export function avatarColor(seed: string): string {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return COLORS[hash % COLORS.length];
}

/** Up to two initials from a name, or "#" when the contact only has a phone number. */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? "").replace(/[^\p{L}\p{N}\s]/gu, "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "#";
  return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : "")).toUpperCase();
}

/** Round contact avatar: initials on a colour taken from the phone number. */
export function Avatar({ name, phone, size = "3rem" }: { name: string | null; phone: string; size?: string }) {
  return (
    <span className="wa-avatar" style={{ "--s": size, background: avatarColor(phone) } as React.CSSProperties} aria-hidden="true">
      {initialsOf(name)}
    </span>
  );
}
