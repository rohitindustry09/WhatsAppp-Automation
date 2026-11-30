"use client";

import { useState } from "react";
import { Icon } from "@/components/ui/Icon";
import { sendJson } from "@/lib/use-api";

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { ok, data } = await sendJson("/api/login", "POST", { password });
    if (ok) {
      window.location.assign("/"); // full navigation so the new session cookie is used everywhere
      return;
    }
    setError(String(data.error ?? "Could not sign in"));
    setBusy(false);
  }

  return (
    <div className="relative grid min-h-screen place-items-center px-4" style={{ background: "var(--bg)" }}>
      {/* WhatsApp Web's login: a green band across the top, the card sitting on it. */}
      <div aria-hidden="true" className="absolute inset-x-0 top-0 h-56" style={{ background: "var(--wa-dark)" }} />
      <div className="relative z-[1] w-full max-w-sm">
        <div className="mb-4 flex items-center gap-2.5 text-white">
          <span className="inline-grid h-9 w-9 place-items-center rounded-full" style={{ background: "var(--wa)" }} aria-hidden="true">
            <Icon name="chat" size={20} />
          </span>
          <span className="text-sm font-semibold uppercase tracking-wide">Whatsapp-Automation</span>
        </div>
        <form onSubmit={handleSubmit} className="card card-pad space-y-5" data-reveal>
          <div>
            <div className="eyebrow">The Brass Town</div>
            <h1 className="page-title">Order desk</h1>
            <p className="lede">Sign in to manage orders, WhatsApp chats and COD confirmations.</p>
          </div>
          <label className="block space-y-1.5">
            <span className="text-sm font-semibold">Password</span>
            <input type="password" className="input" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus required />
          </label>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          <button className="btn btn-primary w-full" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>
    </div>
  );
}
