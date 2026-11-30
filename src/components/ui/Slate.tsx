import type { ReactNode } from "react";

/**
 * The top of every page: an optional eyebrow, the title, a one-line lede and the page's buttons.
 * Loading skeletons use the same header, so it doesn't move when a page loads.
 */
export function Slate({
  eyebrow,
  live,
  title,
  lede,
  actions,
}: {
  eyebrow?: string;
  /** Shows a pulsing green dot in the eyebrow: something is connected or running. */
  live?: boolean;
  title: string;
  lede?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="slate">
      {eyebrow && (
        <div className="eyebrow">
          <span className="dot" data-on={live || undefined} aria-hidden="true" />
          {eyebrow}
        </div>
      )}
      <div className="slate-row">
        <div>
          <h1 className="page-title">{title}</h1>
          {lede && <p className="lede">{lede}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}
