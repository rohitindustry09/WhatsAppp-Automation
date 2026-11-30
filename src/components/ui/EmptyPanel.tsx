import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

/** An empty page: an icon tile, a heading, a line of help and the next step, centred in its card. */
export function EmptyPanel({
  icon,
  heading,
  children,
  action,
}: {
  icon: IconName;
  heading: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="glyph" aria-hidden="true">
        <Icon name={icon} size={22} />
      </span>
      <h2 className="empty-title">{heading}</h2>
      <p className="empty-text">{children}</p>
      {action}
    </div>
  );
}
