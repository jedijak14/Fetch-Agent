"use client";

import { useState, type FormEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  ShieldCheck,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import type { AccountDefaults, AuthStorageInfo, ClientUser } from "@/lib/client-types";
import { readSavedGDriveToken } from "./cloud-dest-fields";

export function getUserInitials(user: Pick<ClientUser, "displayName" | "email">): string {
  const src = (user.displayName || user.email || "U").trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

export function AuthModal({
  open,
  initialMode = "login",
  onClose,
  user,
  storageInfo,
  sessionApiKey,
  defaults,
  onAuthenticated,
  onUserUpdated,
  onSignedOut,
}: {
  open: boolean;
  initialMode?: "login" | "register";
  onClose: () => void;
  user: ClientUser | null;
  storageInfo: AuthStorageInfo | null;
  sessionApiKey: string;
  defaults: AccountDefaults;
  onAuthenticated: (user: ClientUser, info: AuthStorageInfo) => void;
  onUserUpdated: (user: ClientUser, info?: AuthStorageInfo) => void;
  onSignedOut: () => void;
}) {
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [saveCurrentKey, setSaveCurrentKey] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Account settings state (when signed in)
  const [editName, setEditName] = useState("");
  const [newE2bKey, setNewE2bKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [showPwChange, setShowPwChange] = useState(false);
  const [curPassword, setCurPassword] = useState("");
  const [nextPassword, setNextPassword] = useState("");
  const [showDelete, setShowDelete] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");

  if (!open) return null;

  async function handleAuthSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const endpoint = mode === "register" ? "/api/auth/register" : "/api/auth/login";
      const sessionGd = mode === "register" ? readSavedGDriveToken() : "";
      const payload =
        mode === "register"
          ? {
              email: email.trim(),
              password,
              displayName: displayName.trim(),
              e2bApiKey: saveCurrentKey && sessionApiKey.trim() ? sessionApiKey.trim() : undefined,
              gdriveToken: saveCurrentKey && sessionGd ? sessionGd : undefined,
              defaults,
            }
          : {
              email: email.trim(),
              password,
            };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        user?: ClientUser;
        storage?: AuthStorageInfo;
        error?: string;
      };
      if (!res.ok || !data.user) {
        setError(data.error ?? "Authentication failed.");
        return;
      }
      setPassword("");
      setEmail("");
      setDisplayName("");
      onAuthenticated(data.user, data.storage ?? { backend: "local", serverlessEphemeral: false });
      onClose();
    } catch {
      setError("Network error talking to Fetch-Agent server.");
    } finally {
      setBusy(false);
    }
  }

  async function patchAccount(body: Record<string, unknown>, okMessage: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/account", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as {
        user?: ClientUser;
        storage?: AuthStorageInfo;
        error?: string;
      };
      if (!res.ok || !data.user) {
        setError(data.error ?? "Could not update account.");
        return false;
      }
      onUserUpdated(data.user, data.storage);
      setNotice(okMessage);
      return true;
    } catch {
      setError("Network error while saving changes.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleTestSavedKey() {
    setTestingKey(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sandboxes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: newE2bKey.trim() || undefined }),
      });
      const data = (await res.json()) as { sandboxes?: unknown[]; error?: string };
      if (!res.ok) {
        setError(data.error ?? "E2B key check failed.");
        return;
      }
      const cnt = data.sandboxes?.length ?? 0;
      setNotice(`E2B key verified · ${cnt} Fetch-Agent sandbox${cnt === 1 ? "" : "es"} found.`);
    } catch {
      setError("Network error checking E2B key.");
    } finally {
      setTestingKey(false);
    }
  }

  async function handleSignOut() {
    setBusy(true);
    setError(null);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      onSignedOut();
      onClose();
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteAccount() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/account", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: deletePassword }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not delete account.");
        return;
      }
      setDeletePassword("");
      setShowDelete(false);
      onSignedOut();
      onClose();
    } catch {
      setError("Network error deleting account.");
    } finally {
      setBusy(false);
    }
  }

  const sessionGdToken = readSavedGDriveToken();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={user ? "Your account" : "Sign in to Fetch-Agent"}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/10 bg-[#121216] p-6 shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] pb-4">
          {user ? (
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-sm font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                {getUserInitials(user)}
              </div>
              <div className="min-w-0">
                <h2 className="truncate text-base font-semibold text-zinc-100">{user.displayName}</h2>
                <p className="truncate text-xs text-zinc-400">{user.email}</p>
              </div>
            </div>
          ) : (
            <div>
              <h2 className="text-base font-semibold text-zinc-100">
                {mode === "register" ? "Create your account" : "Sign in to Fetch-Agent"}
              </h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                Save your encrypted E2B API key, defaults, and previous chats.
              </p>
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
            aria-label="Close account dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Serverless-without-Postgres advisory */}
        {storageInfo?.serverlessEphemeral && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2.5 text-[11px] leading-relaxed text-amber-200">
            <Database className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>
              Running in <strong>encrypted browser vault mode</strong> (no{" "}
              <code className="font-mono text-amber-100">DATABASE_URL</code> set). Your session,
              saved key, and chats persist on this browser — attach a free Postgres database in
              Vercel settings to sync across multiple devices.
            </span>
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}
        {notice && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span>{notice}</span>
          </div>
        )}

        {/* SIGNED OUT: LOGIN / REGISTER */}
        {!user ? (
          <div className="mt-5">
            <div className="mb-4 grid grid-cols-2 gap-1 rounded-xl border border-white/[0.08] bg-[#09090b] p-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setMode("login");
                  setError(null);
                }}
                className={`rounded-lg py-1.5 font-medium transition ${
                  mode === "login"
                    ? "bg-white/[0.1] text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Sign in
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("register");
                  setError(null);
                }}
                className={`rounded-lg py-1.5 font-medium transition ${
                  mode === "register"
                    ? "bg-white/[0.1] text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Create account
              </button>
            </div>

            <form onSubmit={(e) => void handleAuthSubmit(e)} className="space-y-3.5">
              {mode === "register" && (
                <div>
                  <label htmlFor="auth-name" className="mb-1 block text-xs font-medium text-zinc-300">
                    Name <span className="text-zinc-500">(optional)</span>
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Alex"
                    autoComplete="name"
                    maxLength={64}
                    className="w-full rounded-lg border border-white/10 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
                  />
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="mb-1 block text-xs font-medium text-zinc-300">
                  Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  className="w-full rounded-lg border border-white/10 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
                />
              </div>

              <div>
                <label htmlFor="auth-pw" className="mb-1 block text-xs font-medium text-zinc-300">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="auth-pw"
                    type={showPw ? "text" : "password"}
                    required
                    minLength={mode === "register" ? 8 : 1}
                    maxLength={128}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === "register" ? "At least 8 characters" : "••••••••"}
                    autoComplete={mode === "register" ? "new-password" : "current-password"}
                    className="w-full rounded-lg border border-white/10 bg-[#09090b] px-3 py-2 pr-9 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPw((v) => !v)}
                    aria-label={showPw ? "Hide password" : "Show password"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                  >
                    {showPw ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>

              {mode === "register" && sessionApiKey.trim() && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.05] px-3 py-2.5 text-[11px] text-zinc-300">
                  <input
                    type="checkbox"
                    checked={saveCurrentKey}
                    onChange={(e) => setSaveCurrentKey(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded accent-emerald-500"
                  />
                  <span>
                    Save my current E2B API key to this account{" "}
                    <span className="text-emerald-400">(AES-256-GCM encrypted)</span>
                  </span>
                </label>
              )}

              <button
                type="submit"
                disabled={busy}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {mode === "register" ? "Create account & save chats" : "Sign in"}
              </button>
            </form>

            <p className="mt-4 flex items-center justify-center gap-1.5 text-[11px] text-zinc-500">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-500/80" />
              Passwords hashed with scrypt · API keys encrypted with AES-256-GCM
            </p>
          </div>
        ) : (
          /* SIGNED IN: ACCOUNT PROFILE & ENCRYPTED KEY VAULT */
          <div className="mt-5 space-y-5">
            {/* E2B API Key Vault */}
            <div className="rounded-xl border border-white/[0.08] bg-[#09090b]/80 p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-100">
                  <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
                  Saved E2B API Key
                </span>
                {user.hasE2bApiKey ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                    <Lock className="h-2.5 w-2.5" />
                    {user.e2bApiKeyHint ?? "Saved"}
                  </span>
                ) : (
                  <span className="text-[10px] text-amber-400">Not saved yet</span>
                )}
              </div>

              <div className="relative">
                <input
                  type={showKey ? "text" : "password"}
                  value={newE2bKey}
                  onChange={(e) => setNewE2bKey(e.target.value)}
                  placeholder={
                    user.hasE2bApiKey
                      ? "Paste a new e2b_… key to replace"
                      : "Paste your e2b_… API key to save"
                  }
                  autoComplete="off"
                  className="w-full rounded-lg border border-white/10 bg-[#121216] px-3 py-2 pr-9 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                  aria-label={showKey ? "Hide API key" : "Show API key"}
                >
                  {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy || !newE2bKey.trim()}
                  onClick={async () => {
                    const ok = await patchAccount(
                      { e2bApiKey: newE2bKey.trim() },
                      "E2B API key encrypted & saved to your account.",
                    );
                    if (ok) setNewE2bKey("");
                  }}
                  className="rounded-lg bg-emerald-500 px-3 py-1.5 text-[11px] font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
                >
                  {user.hasE2bApiKey ? "Replace saved key" : "Save key"}
                </button>

                {!newE2bKey.trim() && sessionApiKey.trim() && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void patchAccount(
                        { e2bApiKey: sessionApiKey.trim() },
                        "Current session key saved to your account.",
                      )
                    }
                    className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
                  >
                    Use session key
                  </button>
                )}

                {(user.hasE2bApiKey || newE2bKey.trim()) && (
                  <button
                    type="button"
                    disabled={testingKey}
                    onClick={() => void handleTestSavedKey()}
                    className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] text-zinc-200 hover:bg-white/[0.08] disabled:opacity-40"
                  >
                    {testingKey ? "Testing…" : "Test key"}
                  </button>
                )}

                {user.hasE2bApiKey && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void patchAccount(
                        { e2bApiKey: null },
                        "Saved E2B API key removed from your account.",
                      )
                    }
                    className="ml-auto rounded-lg px-2 py-1.5 text-[11px] text-rose-400 hover:bg-rose-500/10 disabled:opacity-40"
                  >
                    Remove
                  </button>
                )}
              </div>
              <p className="text-[10px] leading-relaxed text-zinc-500">
                Your raw key is encrypted on the server and never sent back to the browser. All sandbox runs &amp; downloads authenticate automatically while signed in.
              </p>
            </div>

            {/* Optional Google Drive token vault */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#09090b]/50 px-3.5 py-2.5 text-xs">
              <div className="flex items-center gap-2">
                <HardDrive className="h-3.5 w-3.5 text-sky-400" />
                <div>
                  <p className="font-medium text-zinc-200">Google Drive OAuth Token</p>
                  <p className="text-[10px] text-zinc-500">
                    {user.hasGdriveToken
                      ? "Encrypted token saved on your account"
                      : "Optional — used automatically for Drive downloads & uploads"}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {sessionGdToken && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void patchAccount(
                        { gdriveToken: sessionGdToken },
                        "Google Drive token encrypted & saved to your account.",
                      )
                    }
                    className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-[10px] font-medium text-sky-300 hover:bg-sky-500/20"
                  >
                    {user.hasGdriveToken ? "Update" : "Save session token"}
                  </button>
                )}
                {user.hasGdriveToken && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void patchAccount({ gdriveToken: null }, "Saved Google Drive token removed.")
                    }
                    className="rounded-md px-2 py-1 text-[10px] text-rose-400 hover:bg-rose-500/10"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {/* Display name */}
            <div className="flex gap-2">
              <input
                type="text"
                value={editName || user.displayName}
                onChange={(e) => setEditName(e.target.value)}
                maxLength={64}
                aria-label="Display name"
                className="flex-1 rounded-lg border border-white/10 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
              />
              <button
                type="button"
                disabled={busy || !editName.trim() || editName.trim() === user.displayName}
                onClick={async () => {
                  const ok = await patchAccount(
                    { displayName: editName.trim() },
                    "Display name updated.",
                  );
                  if (ok) setEditName("");
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.05] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.1] disabled:opacity-40"
              >
                <UserCheck className="h-3.5 w-3.5" /> Save
              </button>
            </div>

            {/* Collapsible Change Password */}
            <div className="space-y-2 border-t border-white/[0.07] pt-3">
              <button
                type="button"
                onClick={() => setShowPwChange((v) => !v)}
                className="text-xs text-zinc-400 hover:text-zinc-200"
              >
                {showPwChange ? "▾ Hide password change" : "▸ Change password"}
              </button>
              {showPwChange && (
                <div className="space-y-2 rounded-xl border border-white/[0.07] bg-[#09090b]/60 p-3">
                  <input
                    type="password"
                    value={curPassword}
                    onChange={(e) => setCurPassword(e.target.value)}
                    placeholder="Current password"
                    autoComplete="current-password"
                    className="w-full rounded-lg border border-white/10 bg-[#121216] px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none"
                  />
                  <input
                    type="password"
                    value={nextPassword}
                    onChange={(e) => setNextPassword(e.target.value)}
                    placeholder="New password (min 8 chars)"
                    autoComplete="new-password"
                    className="w-full rounded-lg border border-white/10 bg-[#121216] px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy || !curPassword || nextPassword.length < 8}
                    onClick={async () => {
                      const ok = await patchAccount(
                        { currentPassword: curPassword, newPassword: nextPassword },
                        "Password updated.",
                      );
                      if (ok) {
                        setCurPassword("");
                        setNextPassword("");
                        setShowPwChange(false);
                      }
                    }}
                    className="rounded-lg bg-white/[0.09] px-3 py-1.5 text-[11px] font-medium text-zinc-100 hover:bg-white/[0.14] disabled:opacity-40"
                  >
                    Update password
                  </button>
                </div>
              )}
            </div>

            {/* Footer actions */}
            <div className="flex items-center justify-between border-t border-white/[0.07] pt-4">
              <button
                type="button"
                onClick={() => setShowDelete((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-rose-400"
              >
                <Trash2 className="h-3 w-3" /> Delete account
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSignOut()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3.5 py-1.5 text-xs font-medium text-zinc-100 transition hover:bg-white/[0.1] disabled:opacity-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </button>
            </div>

            {showDelete && (
              <div className="space-y-2 rounded-xl border border-rose-500/30 bg-rose-500/[0.07] p-3">
                <p className="flex items-center gap-1.5 text-[11px] font-medium text-rose-200">
                  <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                  Permanently delete account, saved keys &amp; all chats?
                </p>
                <input
                  type="password"
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  placeholder="Confirm with your password"
                  className="w-full rounded-lg border border-rose-500/30 bg-[#09090b] px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowDelete(false);
                      setDeletePassword("");
                    }}
                    className="rounded-lg px-2.5 py-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDeleteAccount()}
                    className="rounded-lg bg-rose-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-40"
                  >
                    Delete forever
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
