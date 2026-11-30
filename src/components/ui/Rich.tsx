import { Fragment, type ReactNode } from "react";

/** WhatsApp-style text: *bold* and links, nothing else (every other character is shown as plain text). */
export function rich(text: string): ReactNode {
  return text.split(/(https?:\/\/[^\s]+|\*[^*\n]+\*)/g).map((part, i) => {
    if (/^https?:\/\//.test(part)) {
      return (
        <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="underline" style={{ color: "var(--wa-link)" }}>
          {part}
        </a>
      );
    }
    if (/^\*[^*\n]+\*$/.test(part)) return <strong key={i}>{part.slice(1, -1)}</strong>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}
