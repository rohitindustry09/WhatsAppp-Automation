"use client";

import { useEffect, useState } from "react";

/**
 * Fetches JSON and optionally polls. Keeps the previous data visible while refreshing.
 * Polling pauses while the tab is hidden (so a pile of background tabs doesn't hammer the server) and
 * refreshes straight away when the tab becomes visible again. `reload()` triggers an immediate refetch.
 */
export function useApi<T>(url: string | null, pollMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;

    async function run(target: string) {
      try {
        const res = await fetch(target, { cache: "no-store" });
        if (res.status === 401) {
          window.location.assign("/login");
          return;
        }
        if (!res.ok) throw new Error(`Request failed (${res.status})`);
        const json = (await res.json()) as T;
        if (cancelled) return;
        setData(json);
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Request failed");
      }
    }

    void run(url);

    const onVisible = () => {
      if (!document.hidden) void run(url);
    };
    const id = pollMs ? setInterval(() => !document.hidden && void run(url), pollMs) : null;
    if (pollMs) document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      if (id) clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [url, pollMs, reloadTick]);

  return { data, error, reload: () => setReloadTick((t) => t + 1) };
}

export async function sendJson(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}
