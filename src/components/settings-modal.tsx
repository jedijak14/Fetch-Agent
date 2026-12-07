"use client";

import { ExternalLink, HardDrive, Infinity as InfinityIcon, KeyRound, ShieldCheck, X } from "lucide-react";

export type AgentDefaults = {
  endlessMode: boolean;
  windowMinutes: number;
  concurrency: number;
};

export function SettingsModal({
  open,
  onClose,
  apiKey,
  setApiKey,
  rememberKey,
  setRememberKey,
  defaults,
  setDefaults,
  storageBackend,
}: {
  open: boolean;
  onClose: () => void;
  apiKey: string;
  setApiKey: (v: string) => void;
  rememberKey: boolean;
  setRememberKey: (v: boolean) => void;
  defaults: AgentDefaults;
  setDefaults: (d: AgentDefaults) => void;
  storageBackend: "postgres" | "local" | null;
}) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Agent settings"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#121216] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] pb-4">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">Sandbox & Runtime Settings</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Bring your own E2B key. Credentials never touch disk or database storage.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
            aria-label="Close settings"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-5">
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor="settings-e2b-key" className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
                E2B API Key
              </label>
              <a
                href="https://e2b.dev/dashboard?tab=keys"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-emerald-400 hover:text-emerald-300"
              >
                Get key <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <input
              id="settings-e2b-key"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="e2b_…"
              autoComplete="off"
              className="w-full rounded-lg border border-white/10 bg-[#09090b] px-3 py-2.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
            />
            <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
              <input
                type="checkbox"
                checked={rememberKey}
                onChange={(e) => setRememberKey(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-emerald-500"
              />
              Keep in browser <code className="font-mono text-[11px] text-zinc-300">sessionStorage</code> for this tab only
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="settings-window" className="mb-1.5 block text-xs font-medium text-zinc-300">
                Default Runtime Window
              </label>
              <select
                id="settings-window"
                value={defaults.windowMinutes}
                onChange={(e) => setDefaults({ ...defaults, windowMinutes: Number(e.target.value) })}
                className="w-full rounded-lg border border-white/10 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
              >
                <option value={30}>30 min cycle</option>
                <option value={58}>58 min (E2B Hobby — rotate @ 53m)</option>
                <option value={180}>3 hours (E2B Pro)</option>
                <option value={720}>12 hours (E2B Pro)</option>
                <option value={1440}>24 hours (E2B Pro max)</option>
              </select>
            </div>
            <div>
              <label htmlFor="settings-conc" className="mb-1.5 block text-xs font-medium text-zinc-300">
                Parallel RAR Downloads
              </label>
              <select
                id="settings-conc"
                value={defaults.concurrency}
                onChange={(e) => setDefaults({ ...defaults, concurrency: Number(e.target.value) })}
                className="w-full rounded-lg border border-white/10 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
              >
                <option value={1}>1× (strict hosts / low rate limit)</option>
                <option value={2}>2× balanced</option>
                <option value={3}>3× recommended</option>
                <option value={4}>4× fast CDN</option>
                <option value={6}>6× maximum speed</option>
              </select>
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-white/[0.08] bg-[#09090b]/70 p-3.5">
            <input
              type="checkbox"
              checked={defaults.endlessMode}
              onChange={(e) => setDefaults({ ...defaults, endlessMode: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-emerald-500"
            />
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs font-medium text-zinc-100">
                <InfinityIcon className="h-3.5 w-3.5 text-emerald-400" />
                Enable Endless Mode by default (exceeds 1-hour limit)
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-400">
                Uses E2B&apos;s native <code className="font-mono text-zinc-300">onTimeout: &quot;pause&quot;</code> lifecycle and
                proactively snapshots &amp; resumes every cycle to reset the 1-hour continuous runtime clock without losing a single byte.
              </p>
            </div>
          </label>

          <div className="space-y-2 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5 text-[11px] text-zinc-400">
            <p className="flex items-center gap-1.5 font-medium text-zinc-200">
              <HardDrive className="h-3.5 w-3.5 text-zinc-400" />
              Handling 100GB+ archives (disk ceiling note)
            </p>
            <p className="leading-relaxed">
              Standard E2B sandboxes include 10–25 GiB disk (Hobby) / 20–50 GiB (Pro). Endless Mode removes the{" "}
              <span className="text-zinc-200">time limit</span>; for archives larger than sandbox disk, choose{" "}
              <span className="text-zinc-200">Cloud Relay</span> in the execution plan so completed volumes stream straight to S3/R2/Drive and reclaim disk automatically.
            </p>
          </div>

          <div className="flex items-center justify-between border-t border-white/[0.07] pt-4 text-[11px] text-zinc-500">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
              Session store:{" "}
              <span className="font-mono text-zinc-300">
                {storageBackend === "postgres" ? "PostgreSQL (Drizzle)" : storageBackend === "local" ? "Local JSON (.data)" : "Checking…"}
              </span>
            </span>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
