"use client";

import { useLayoutEffect, useRef } from "react";

export interface TabItem<T extends string> {
  id: T;
  label: string;
  count?: number;
}

/** A row of tabs with one white pill that glides under the chosen one. */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}) {
  const list = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const place = () => {
      const on = element.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!on) return;
      element.style.setProperty("--pill-x", `${on.offsetLeft}px`);
      element.style.setProperty("--pill-w", `${on.offsetWidth}px`);
    };
    place();
    // Enable the gliding transition only after the first placement, so the pill appears in place.
    const ready = requestAnimationFrame(() => element.setAttribute("data-ready", ""));
    window.addEventListener("resize", place);
    return () => {
      cancelAnimationFrame(ready);
      window.removeEventListener("resize", place);
    };
  }, [value, tabs]);

  return (
    <div ref={list} className="tabs" role="tablist" aria-label={label}>
      {tabs.map((tab) => (
        <button key={tab.id} type="button" role="tab" className="tab" aria-selected={value === tab.id} onClick={() => onChange(tab.id)}>
          {tab.label}
          {tab.count !== undefined && ` · ${tab.count}`}
        </button>
      ))}
    </div>
  );
}
