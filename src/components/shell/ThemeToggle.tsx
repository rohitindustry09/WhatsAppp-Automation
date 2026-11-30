"use client";

import { useSyncExternalStore } from "react";
import { Icon, type IconName } from "@/components/ui/Icon";

type Theme = "system" | "light" | "dark";
const ORDER: Theme[] = ["system", "light", "dark"];
const ICON: Record<Theme, IconName> = { system: "monitor", light: "sun", dark: "moon" };
const LABEL: Record<Theme, string> = { system: "System theme", light: "Light theme", dark: "Dark theme" };

function subscribe(onChange: () => void) {
  window.addEventListener("wa-theme-change", onChange);
  return () => window.removeEventListener("wa-theme-change", onChange);
}

function read(): Theme {
  try {
    const stored = localStorage.getItem("wa-theme");
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

/** Applies a theme to <html>. "system" follows the OS. Shared with the pre-paint script in the root layout. */
export function applyTheme(theme: Theme) {
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

/** Cycles system, light, dark. */
export function ThemeToggle() {
  const theme = useSyncExternalStore(subscribe, read, () => "system" as Theme);

  function cycle() {
    const next = ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length];
    try {
      localStorage.setItem("wa-theme", next);
    } catch {
      // Private mode: still applies for this visit.
    }
    // Cross-fade the colours for a moment (see html.theme-fade in globals.css) instead of snapping.
    const root = document.documentElement;
    root.classList.add("theme-fade");
    applyTheme(next);
    window.dispatchEvent(new Event("wa-theme-change"));
    window.setTimeout(() => root.classList.remove("theme-fade"), 350);
  }

  return (
    <button type="button" className="shell-item" onClick={cycle} title={`${LABEL[theme]} (click to change)`} aria-label={`${LABEL[theme]}, click to change`}>
      <span className="shell-item-icon">
        <Icon name={ICON[theme]} />
      </span>
      <span className="shell-item-label">{LABEL[theme]}</span>
    </button>
  );
}
