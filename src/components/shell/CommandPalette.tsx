"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { flattenNav } from "./navItems";

/** Ctrl/⌘ K: jump to any page by typing part of its name. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return flattenNav().filter((e) => !q || e.label.toLowerCase().includes(q) || e.group.toLowerCase().includes(q));
  }, [query]);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  if (!open) return null;

  function go(url: string) {
    onClose();
    setQuery("");
    setIndex(0);
    router.push(url);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndex((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && results[index]) {
      go(results[index].url);
    } else if (e.key === "Escape") {
      onClose();
    }
  }

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette card" role="dialog" aria-modal="true" aria-label="Search pages" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={input}
          className="input"
          placeholder="Search pages…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
          aria-label="Search pages"
        />
        <ul className="palette-results" role="listbox">
          {results.length === 0 && <li className="palette-empty">No pages match “{query}”.</li>}
          {results.map((r, i) => (
            <li key={r.url + r.label} role="option" aria-selected={i === index}>
              <button type="button" className="palette-result" data-active={i === index} onMouseEnter={() => setIndex(i)} onClick={() => go(r.url)}>
                <span className="palette-label">{r.label}</span>
                {r.group && <span className="palette-group">{r.group}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
