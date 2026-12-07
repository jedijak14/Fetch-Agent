"use client";

import { useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  HardDrive,
  Infinity as InfinityIcon,
  KeyRound,
  Loader2,
  Lock,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  User,
  X,
} from "lucide-react";
import type { ClientUser } from "@/lib/client-types";

export type AgentDefaults = {
  endlessMode: boolean;
  windowMinutes: number;
  concurrency: number;
};

export type LiveSandboxItem = {
  sandboxId: string;
  state: "running" | "paused";
  label: string;
  jobId: string | null;
  startedAt: string;
  endAt: string;
  cpuCount: number;
  memoryMB: number;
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
  user,
  onOpenAuth,
  onSaveAccountKey,
  onAttachSandbox,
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
  user?: ClientUser | null;
  onOpenAuth?: (mode: "login" | "register") => void;
  onSaveAccountKey?: (key: string | null) => Promise<void>;
  onAttachSandbox?: (sandboxId: string) => Promise<void>;
}) {
  const [testing, setTesting] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [testOk, setTestOk] = useState(false);
  const [sandboxes, setSandboxes] = useState<LiveSandboxItem[]>([]);
  const [manualId, setManualId] = useState("");
  const [attachingId, setAttachingId] = useState<string | null>(null);

  if (!open) return null;

  const hasAnyKey = Boolean(apiKey.trim() || user?.hasE2bApiKey);

  async function testAndList() {
    if (!hasAnyKey) {
      setTestError("Paste your E2B API key first.");
      return;
    }
    setTesting(true);
    setTestError(null);
    setTestOk(false);
    try {
      const res = await fetch("/api/sandboxes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: apiKey.trim() || undefined }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        sandboxes?: LiveSandboxItem[];
        error?: string;
      };
      if (!res.ok) {
        setTestError(data.error ?? "Failed to connect to E2B.");
        return;
      }
      setTestOk(true);
      setSandboxes(data.sandboxes ?? []);
    } catch {
      setTestError("Network error talking to Fetch-Agent server.");
    } finally {
      setTesting(false);
    }
  }

  async function handleSaveToAccount() {
    if (!onSaveAccountKey || !apiKey.trim()) return;
    setSavingKey(true);
    setTestError(null);
    setSavedNotice(null);
    try {
      await onSaveAccountKey(apiKey.trim());
      setApiKey("");
      setSavedNotice("E2B API key encrypted & saved to your account.");
    } catch (e) {
      setTestError(e instanceof Error ? e.message : "Could not save API key.");
    } finally {
      setSavingKey(false);
    }
  }

  async function handleRemoveSavedKey() {
    if (!onSaveAccountKey) return;
    setSavingKey(true);
    setTestError(null);
    setSavedNotice(null);
    try {
      await onSaveAccountKey(null);
      setSavedNotice("Saved E2B API key removed from your account.");
    } catch (e) {
      setTestError(e instanceof Error ? e.message : "Could not remove saved key.");
    } finally {
      setSavingKey(false);
    }
  }

  async function handleAttach(id: string) {
    if (!onAttachSandbox || !id.trim()) return;
    setAttachingId(id.trim());
    setTestError(null);
    try {
      await onAttachSandbox(id.trim());
      onClose();
    } catch (e) {
      setTestError(e instanceof Error ? e.message : "Could not attach to that sandbox.");
    } finally {
      setAttachingId(null);
    }
  }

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
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-white/10 bg-[#121216] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] pb-4">
          <div>
            <h2 className="text-base font-semibold text-zinc-100">Sandbox &amp; Runtime Settings</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              {user
                ? "Signed in — save your E2B key (AES-256-GCM encrypted) and defaults to your account."
                : "Bring your own E2B key, or sign in to save your encrypted key & chat history."}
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
            <div className="mb-1.5 flex items-center justify-between gap-2">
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

            {user?.hasE2bApiKey && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] px-3 py-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 text-emerald-200">
                  <Lock className="h-3 w-3 text-emerald-400" />
                  Saved on account:{" "}
                  <code className="font-mono text-emerald-300">{user.e2bApiKeyHint ?? "e2b_••••"}</code>
                </span>
                {onSaveAccountKey && (
                  <button
                    type="button"
                    disabled={savingKey}
                    onClick={() => void handleRemoveSavedKey()}
                    className="text-[10px] text-rose-400 hover:text-rose-300 disabled:opacity-40"
                  >
                    Remove
                  </button>
                )}
              </div>
            )}

            <div className="flex gap-2">
              <input
                id="settings-e2b-key"
                type="password"
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  setTestOk(false);
                  setSavedNotice(null);
                }}
                placeholder={
                  user?.hasE2bApiKey
                    ? "Leave blank to use saved key, or paste new e2b_…"
                    : "e2b_…"
                }
                autoComplete="off"
                className="flex-1 rounded-lg border border-white/10 bg-[#09090b] px-3 py-2.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
              />
              <button
                type="button"
                onClick={testAndList}
                disabled={testing || !hasAnyKey}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.1] disabled:opacity-40"
              >
                {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Test &amp; Sync
              </button>
            </div>

            {user && onSaveAccountKey ? (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={savingKey || !apiKey.trim()}
                  onClick={() => void handleSaveToAccount()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-3 py-1.5 text-[11px] font-medium text-emerald-200 ring-1 ring-emerald-500/30 transition hover:bg-emerald-500/30 disabled:opacity-40"
                >
                  {savingKey ? <Loader2 className="h-3 w-3 animate-spin" /> : <Lock className="h-3 w-3" />}
                  {user.hasE2bApiKey ? "Replace saved account key" : "Save key to account"}
                </button>
                <span className="text-[10px] text-zinc-500">AES-256-GCM encrypted</span>
              </div>
            ) : (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
                  <input
                    type="checkbox"
                    checked={rememberKey}
                    onChange={(e) => setRememberKey(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-emerald-500"
                  />
                  Keep in <code className="font-mono text-[11px] text-zinc-300">sessionStorage</code> for this tab
                </label>
                {onOpenAuth && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenAuth("register");
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 hover:text-emerald-300"
                  >
                    <User className="h-3 w-3" />
                    Sign in to save key
                  </button>
                )}
              </div>
            )}

            {savedNotice && (
              <p className="mt-2 flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                {savedNotice}
              </p>
            )}

            {testError && (
              <p className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
                {testError}
              </p>
            )}

            {testOk && (
              <div className="mt-2.5 space-y-2 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.05] p-3">
                <p className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  E2B key verified · {sandboxes.length} Fetch-Agent sandbox{sandboxes.length === 1 ? "" : "es"} found
                </p>
                {sandboxes.length > 0 && (
                  <div className="max-h-36 space-y-1.5 overflow-y-auto">
                    {sandboxes.map((s) => (
                      <div
                        key={s.sandboxId}
                        className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#09090b]/80 px-2.5 py-1.5 text-[11px]"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-zinc-200">{s.label}</p>
                          <p className="truncate font-mono text-[10px] text-zinc-500">
                            {s.sandboxId} ·{" "}
                            <span className={s.state === "running" ? "text-emerald-400" : "text-amber-400"}>
                              {s.state}
                            </span>
                          </p>
                        </div>
                        {onAttachSandbox && (
                          <button
                            type="button"
                            disabled={attachingId !== null}
                            onClick={() => handleAttach(s.sandboxId)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-1 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40"
                          >
                            {attachingId === s.sandboxId ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <PlugZap className="h-3 w-3" />
                            )}
                            Attach
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {onAttachSandbox && hasAnyKey && (
              <div className="mt-2.5 flex gap-2">
                <input
                  type="text"
                  value={manualId}
                  onChange={(e) => setManualId(e.target.value)}
                  placeholder="Reconnect by E2B sandbox ID (or use /attach <id>)"
                  autoComplete="off"
                  className="flex-1 rounded-lg border border-white/[0.08] bg-[#09090b] px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!manualId.trim() || attachingId !== null}
                  onClick={() => handleAttach(manualId)}
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-white/[0.09] disabled:opacity-40"
                >
                  {attachingId === manualId.trim() ? "…" : "Attach"}
                </button>
              </div>
            )}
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
                Parallel Downloads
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
              Handling 100GB+ archives &amp; Google Drive
            </p>
            <p className="leading-relaxed">
              Standard E2B sandboxes include 10–25 GiB disk (Hobby) / 20–50 GiB (Pro). Paste public Google Drive file or folder links directly to download (large-file virus-scan bypass included), or pick{" "}
              <span className="text-zinc-200">Cloud Relay → Google Drive / S3 / R2</span> so completed files stream straight to cloud storage and clear disk automatically.
            </p>
          </div>

          <div className="flex items-center justify-between border-t border-white/[0.07] pt-4 text-[11px] text-zinc-500">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
              Account store:{" "}
              <span className="font-mono text-zinc-300">
                {storageBackend === "postgres"
                  ? "PostgreSQL (Drizzle)"
                  : storageBackend === "local"
                    ? "Local + Encrypted Vault"
                    : "Checking…"}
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
