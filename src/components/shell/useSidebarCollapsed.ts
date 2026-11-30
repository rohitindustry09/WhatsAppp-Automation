"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";

const KEY = "wa-sidebar";

function subscribe(onChange: () => void) {
  window.addEventListener("wa-sidebar-change", onChange);
  return () => window.removeEventListener("wa-sidebar-change", onChange);
}

function read(): boolean {
  try {
    // WhatsApp Web style: a slim icon rail until the user opens it.
    return localStorage.getItem(KEY) !== "open";
  } catch {
    return true;
  }
}

/** Remembers whether the sidebar is an icon-only rail, and mirrors it on <html> for the CSS. */
export function useSidebarCollapsed(): [boolean, () => void] {
  const collapsed = useSyncExternalStore(subscribe, read, () => true);

  useEffect(() => {
    document.documentElement.dataset.sidebar = collapsed ? "collapsed" : "open";
  }, [collapsed]);

  const toggle = useCallback(() => {
    try {
      localStorage.setItem(KEY, read() ? "open" : "collapsed");
    } catch {
      // Private mode: the preference just isn't remembered.
    }
    window.dispatchEvent(new Event("wa-sidebar-change"));
  }, []);

  return [collapsed, toggle];
}
