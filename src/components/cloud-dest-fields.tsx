"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, ExternalLink, FileKey, FolderOpen, KeyRound, LogOut } from "lucide-react";
import type { CloudDestination } from "@/lib/client-types";
import {
  normalizeGoogleDriveToken,
  parseGoogleDriveFolderInput,
  validateServiceAccountJson,
} from "@/lib/gdrive";

export type CloudFormMode = "gdrive" | "s3" | "rclone" | "put";

export type CloudFormState = {
  mode: CloudFormMode;
  // Direct Google Drive
  gdAuthMode: "oauth" | "service_account";
  gdToken: string;
  gdClientId: string;
  gdClientSecret: string;
  gdServiceAccountJson: string;
  gdFolder: string;
  gdTeamDriveId: string;
  // HTTP PUT
  putUrl: string;
  putHeaders: string;
  // S3 / R2 / B2
  endpoint: string;
  region: string;
  bucket: string;
  key: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  // Generic rclone
  rcConfig: string;
  rcDest: string;
};

export const GDRIVE_SESSION_KEY = "fetch_agent_gdrive_token";

export function readSavedGDriveToken(): string {
  if (typeof window === "undefined") return "";
  try {
    return sessionStorage.getItem(GDRIVE_SESSION_KEY) ?? "";
  } catch {
    return "";
  }
}

export function writeSavedGDriveToken(token: string) {
  if (typeof window === "undefined") return;
  try {
    if (token.trim()) sessionStorage.setItem(GDRIVE_SESSION_KEY, token.trim());
    else sessionStorage.removeItem(GDRIVE_SESSION_KEY);
  } catch {
    /* ignore */
  }
}

export function createDefaultCloudForm(defaultMode: CloudFormMode = "gdrive"): CloudFormState {
  return {
    mode: defaultMode,
    gdAuthMode: "oauth",
    gdToken: "",
    gdClientId: "",
    gdClientSecret: "",
    gdServiceAccountJson: "",
    gdFolder: "",
    gdTeamDriveId: "",
    putUrl: "",
    putHeaders: "",
    endpoint: "",
    region: "auto",
    bucket: "",
    key: "",
    accessKeyId: "",
    secretAccessKey: "",
    sessionToken: "",
    rcConfig: "",
    rcDest: "",
  };
}

export function cloudFormToDestination(state: CloudFormState): CloudDestination {
  if (state.mode === "gdrive") {
    return {
      mode: "gdrive",
      authMode: state.gdAuthMode,
      token: state.gdToken.trim(),
      clientId: state.gdClientId.trim(),
      clientSecret: state.gdClientSecret.trim(),
      serviceAccountJson: state.gdServiceAccountJson.trim(),
      folder: state.gdFolder.trim(),
      teamDriveId: state.gdTeamDriveId.trim(),
    };
  }
  if (state.mode === "put") {
    return {
      mode: "put",
      url: state.putUrl.trim(),
      headers: state.putHeaders,
    };
  }
  if (state.mode === "s3") {
    return {
      mode: "s3",
      endpoint: state.endpoint.trim(),
      region: state.region.trim(),
      bucket: state.bucket.trim(),
      key: state.key.trim(),
      accessKeyId: state.accessKeyId.trim(),
      secretAccessKey: state.secretAccessKey.trim(),
      sessionToken: state.sessionToken.trim(),
    };
  }
  return {
    mode: "rclone",
    config: state.rcConfig,
    dest: state.rcDest.trim(),
  };
}

const inputCls =
  "w-full rounded-lg border border-white/10 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-600 transition focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/15";
const labelCls = "mb-1 block text-[11px] font-medium text-zinc-400";

function GoogleDriveMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
      <path fill="#34A853" d="M8.5 3.5h7l6 10.5h-7z" />
      <path fill="#4285F4" d="M1.5 14l3.5 6h14l-3.5-6z" />
      <path fill="#FBBC05" d="M8.5 3.5L1.5 14l3.5 6 7-10.5z" />
    </svg>
  );
}

export function CloudDestFields({
  value,
  onChange,
  allowPut = true,
  keyPlaceholder = "releases/my-archive",
  compact = false,
  onGDriveTokenChange,
}: {
  value: CloudFormState;
  onChange: (next: CloudFormState) => void;
  allowPut?: boolean;
  keyPlaceholder?: string;
  compact?: boolean;
  onGDriveTokenChange?: (token: string) => void;
}) {
  const [oauthStatus, setOauthStatus] = useState<{ configured: boolean; redirectUri: string } | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [showTokenHelp, setShowTokenHelp] = useState(false);
  const [showCustomOAuth, setShowCustomOAuth] = useState(false);
  const saFileRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  // Hydrate saved session token & check server OAuth availability
  useEffect(() => {
    let cancelled = false;
    const saved = readSavedGDriveToken();
    if (saved && !valueRef.current.gdToken) {
      window.setTimeout(() => {
        if (!cancelled && !valueRef.current.gdToken) {
          onChange({ ...valueRef.current, gdToken: saved });
        }
      }, 0);
    }
    fetch("/api/auth/gdrive/status", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { oauthConfigured?: boolean; redirectUri?: string } | null) => {
        if (!cancelled && d) {
          setOauthStatus({
            configured: Boolean(d.oauthConfigured),
            redirectUri: d.redirectUri ?? "",
          });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Receive token from same-origin Google OAuth popup
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const data = e.data as { type?: string; tokenJson?: string; error?: string } | null;
      if (!data || typeof data !== "object") return;
      if (data.type === "fetch-agent-gdrive-token" && data.tokenJson) {
        setOauthError(null);
        writeSavedGDriveToken(data.tokenJson);
        onGDriveTokenChange?.(data.tokenJson);
        onChange({ ...valueRef.current, mode: "gdrive", gdAuthMode: "oauth", gdToken: data.tokenJson });
      } else if (data.type === "fetch-agent-gdrive-error") {
        setOauthError(data.error ?? "Google sign-in failed.");
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [onChange, onGDriveTokenChange]);

  const tabs: { id: CloudFormMode; label: string }[] = allowPut
    ? [
        { id: "gdrive", label: "Google Drive" },
        { id: "s3", label: "S3 / R2 / B2" },
        { id: "rclone", label: "rclone" },
        { id: "put", label: "PUT URL" },
      ]
    : [
        { id: "gdrive", label: "Google Drive" },
        { id: "s3", label: "S3 / R2 / B2" },
        { id: "rclone", label: "rclone (70+)" },
      ];

  const activeMode: CloudFormMode = !allowPut && value.mode === "put" ? "gdrive" : value.mode;

  const folderInfo = useMemo(() => parseGoogleDriveFolderInput(value.gdFolder), [value.gdFolder]);

  const tokenCheck = useMemo(() => {
    if (!value.gdToken.trim()) return null;
    return normalizeGoogleDriveToken(value.gdToken);
  }, [value.gdToken]);

  const saCheck = useMemo(() => {
    if (!value.gdServiceAccountJson.trim()) return null;
    return validateServiceAccountJson(value.gdServiceAccountJson);
  }, [value.gdServiceAccountJson]);

  const openGooglePopup = () => {
    setOauthError(null);
    const w = 520;
    const h = 640;
    const left = window.screenX + Math.max(0, (window.outerWidth - w) / 2);
    const top = window.screenY + Math.max(0, (window.outerHeight - h) / 2);
    const popup = window.open(
      "/api/auth/gdrive/start",
      "fetch_agent_gdrive_oauth",
      `width=${w},height=${h},left=${left},top=${top},noopener=false`,
    );
    if (!popup) {
      setOauthError("Popup blocked by browser. Allow popups for this site and click again.");
    }
  };

  const updateGDriveToken = (next: string) => {
    writeSavedGDriveToken(next);
    onGDriveTokenChange?.(next);
    onChange({ ...value, gdToken: next });
  };

  const applyPreset = (preset: "aws" | "r2" | "b2") => {
    if (preset === "aws") onChange({ ...value, mode: "s3", endpoint: "", region: "us-east-1" });
    if (preset === "r2")
      onChange({
        ...value,
        mode: "s3",
        endpoint: "https://<account-id>.r2.cloudflarestorage.com",
        region: "auto",
      });
    if (preset === "b2")
      onChange({
        ...value,
        mode: "s3",
        endpoint: "https://s3.us-west-004.backblazeb2.com",
        region: "us-west-004",
      });
  };

  return (
    <div className="space-y-3">
      <div
        className="flex gap-1 rounded-lg border border-white/[0.06] bg-[#09090b] p-1 text-xs"
        role="tablist"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeMode === t.id}
            onClick={() => onChange({ ...value, mode: t.id })}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-medium transition ${
              activeMode === t.id
                ? "bg-zinc-800 text-zinc-100 shadow-sm"
                : "text-zinc-500 hover:text-zinc-300"
            }`}
          >
            {t.id === "gdrive" && <GoogleDriveMark />}
            <span className="truncate">{t.label}</span>
          </button>
        ))}
      </div>

      {activeMode === "gdrive" && (
        <div className="space-y-3">
          {/* Folder URL / ID / Path */}
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="flex items-center gap-1 text-[11px] font-medium text-zinc-400">
                <FolderOpen className="h-3 w-3 text-emerald-400" />
                Destination folder URL, ID, or path (optional)
              </label>
              <span className="truncate font-mono text-[10px] text-emerald-400/90">
                → {folderInfo.label}
              </span>
            </div>
            <input
              className={`${inputCls} font-mono`}
              value={value.gdFolder}
              onChange={(e) => onChange({ ...value, gdFolder: e.target.value })}
              placeholder="https://drive.google.com/drive/folders/1AbC…  or  Fetch-Agent/Backups"
              autoComplete="off"
            />
          </div>

          {/* Auth mode switcher */}
          <div className="flex items-center gap-1.5 text-[11px]">
            <span className="text-zinc-500">Auth:</span>
            <button
              type="button"
              onClick={() => onChange({ ...value, gdAuthMode: "oauth" })}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] transition ${
                value.gdAuthMode === "oauth"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : "border-white/10 bg-white/[0.02] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <KeyRound className="h-3 w-3" />
              Google OAuth / Token
            </button>
            <button
              type="button"
              onClick={() => onChange({ ...value, gdAuthMode: "service_account" })}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] transition ${
                value.gdAuthMode === "service_account"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : "border-white/10 bg-white/[0.02] text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <FileKey className="h-3 w-3" />
              Service Account JSON
            </button>
          </div>

          {value.gdAuthMode === "oauth" && (
            <div className="space-y-2.5">
              {oauthStatus?.configured && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={openGooglePopup}
                    className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:bg-white/[0.12]"
                  >
                    <GoogleDriveMark />
                    {tokenCheck?.ok ? "Reconnect Google Drive" : "Sign in with Google Drive"}
                  </button>
                  {tokenCheck?.ok && (
                    <button
                      type="button"
                      onClick={() => updateGDriveToken("")}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-zinc-400 hover:bg-white/[0.06] hover:text-rose-300"
                    >
                      <LogOut className="h-3 w-3" /> Clear
                    </button>
                  )}
                </div>
              )}

              {oauthError && (
                <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
                  {oauthError}
                </p>
              )}

              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-[11px] font-medium text-zinc-400">
                    OAuth access token (<code className="font-mono text-zinc-300">ya29…</code>) or{" "}
                    <code className="font-mono text-zinc-300">rclone authorize &quot;drive&quot;</code> JSON *
                  </label>
                  {value.gdToken && (
                    <button
                      type="button"
                      onClick={() => updateGDriveToken("")}
                      className="text-[10px] text-zinc-500 hover:text-rose-300"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <textarea
                  className={`${inputCls} font-mono`}
                  rows={compact ? 2 : 3}
                  value={value.gdToken}
                  onChange={(e) => updateGDriveToken(e.target.value)}
                  placeholder='ya29.a0...   OR   {"access_token":"...","refresh_token":"..."}'
                  autoComplete="off"
                />
                {tokenCheck && (
                  <p
                    className={`mt-1 flex items-center gap-1 text-[11px] ${
                      tokenCheck.ok ? "text-emerald-400" : "text-rose-300"
                    }`}
                  >
                    {tokenCheck.ok ? (
                      <>
                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                        {tokenCheck.hasRefreshToken
                          ? "Valid OAuth token with refresh_token (auto-refreshes past 1 hour)."
                          : "Valid short-lived access token (~1 hr lifetime; use refresh_token JSON or Service Account for multi-hour jobs)."}
                      </>
                    ) : (
                      tokenCheck.error
                    )}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[11px]">
                <button
                  type="button"
                  onClick={() => setShowTokenHelp((v) => !v)}
                  className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-200"
                >
                  {showTokenHelp ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                  How to get a direct Google Drive token
                </button>
                <button
                  type="button"
                  onClick={() => setShowCustomOAuth((v) => !v)}
                  className="inline-flex items-center gap-1 text-zinc-500 hover:text-zinc-300"
                >
                  {showCustomOAuth ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                  Custom client ID / Shared Drive
                </button>
              </div>

              {showTokenHelp && (
                <div className="space-y-1.5 rounded-lg border border-white/[0.07] bg-[#09090b]/80 p-3 text-[11px] leading-relaxed text-zinc-400">
                  <p>
                    <strong className="text-zinc-200">Fastest (no install):</strong> Open{" "}
                    <a
                      href="https://developers.google.com/oauthplayground/?scope=https://www.googleapis.com/auth/drive"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 text-emerald-400 hover:underline"
                    >
                      Google OAuth Playground <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                    , click <em>Authorize APIs</em> → <em>Exchange authorization code for tokens</em>, and paste the{" "}
                    <code className="font-mono text-zinc-300">ya29…</code> access token above.
                  </p>
                  <p>
                    <strong className="text-zinc-200">Best for multi-hour runs:</strong> Run{" "}
                    <code className="font-mono text-zinc-300">rclone authorize &quot;drive&quot;</code> locally and paste
                    the output JSON (includes a <code className="font-mono text-zinc-300">refresh_token</code>).
                  </p>
                  {oauthStatus && !oauthStatus.configured && (
                    <p>
                      <strong className="text-zinc-200">1-click Sign-In:</strong> Add{" "}
                      <code className="font-mono text-zinc-300">GOOGLE_CLIENT_ID</code> &amp;{" "}
                      <code className="font-mono text-zinc-300">GOOGLE_CLIENT_SECRET</code> in Vercel env vars with
                      redirect URI{" "}
                      <code className="break-all font-mono text-zinc-300">{oauthStatus.redirectUri}</code>.
                    </p>
                  )}
                </div>
              )}

              {showCustomOAuth && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label className={labelCls}>OAuth Client ID (optional)</label>
                    <input
                      className={`${inputCls} font-mono`}
                      value={value.gdClientId}
                      onChange={(e) => onChange({ ...value, gdClientId: e.target.value })}
                      placeholder="12345.apps.googleusercontent.com"
                      autoComplete="off"
                    />
                  </div>
                  <div>
                    <label className={labelCls}>OAuth Client Secret (optional)</label>
                    <input
                      type="password"
                      className={`${inputCls} font-mono`}
                      value={value.gdClientSecret}
                      onChange={(e) => onChange({ ...value, gdClientSecret: e.target.value })}
                      autoComplete="off"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className={labelCls}>Shared Drive (Team Drive) ID (optional)</label>
                    <input
                      className={`${inputCls} font-mono`}
                      value={value.gdTeamDriveId}
                      onChange={(e) => onChange({ ...value, gdTeamDriveId: e.target.value })}
                      placeholder="0ABcDeFgHiJkLmNoP"
                      autoComplete="off"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {value.gdAuthMode === "service_account" && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-zinc-400">
                  Service Account JSON key *
                </label>
                <button
                  type="button"
                  onClick={() => saFileRef.current?.click()}
                  className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-300 hover:border-emerald-500/40 hover:text-emerald-300"
                >
                  Load .json file
                </button>
                <input
                  ref={saFileRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const txt = await file.text();
                    onChange({ ...value, gdServiceAccountJson: txt });
                    e.target.value = "";
                  }}
                />
              </div>
              <textarea
                className={`${inputCls} font-mono`}
                rows={compact ? 3 : 4}
                value={value.gdServiceAccountJson}
                onChange={(e) => onChange({ ...value, gdServiceAccountJson: e.target.value })}
                placeholder='{"type":"service_account","client_email":"...@...iam.gserviceaccount.com","private_key":"-----BEGIN PRIVATE KEY-----..."}'
                autoComplete="off"
              />
              {saCheck && (
                <p
                  className={`flex items-center gap-1 text-[11px] ${
                    saCheck.ok ? "text-emerald-400" : "text-rose-300"
                  }`}
                >
                  {saCheck.ok ? (
                    <>
                      <CheckCircle2 className="h-3 w-3 shrink-0" />
                      Share the target Google Drive folder or Shared Drive with{" "}
                      <code className="font-mono text-emerald-300">{saCheck.clientEmail}</code> (Editor).
                    </>
                  ) : (
                    saCheck.error
                  )}
                </p>
              )}
              <div>
                <label className={labelCls}>Shared Drive (Team Drive) ID (optional)</label>
                <input
                  className={`${inputCls} font-mono`}
                  value={value.gdTeamDriveId}
                  onChange={(e) => onChange({ ...value, gdTeamDriveId: e.target.value })}
                  placeholder="0ABcDeFgHiJkLmNoP"
                  autoComplete="off"
                />
              </div>
            </div>
          )}

          {!compact && (
            <p className="text-[11px] text-zinc-500">
              Streams directly from E2B → Google Drive with 64 MB resumable chunks. Credentials stay strictly in memory and are scrubbed from the sandbox on completion.
            </p>
          )}
        </div>
      )}

      {activeMode === "s3" && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
            <span>Presets:</span>
            {(
              [
                ["r2", "Cloudflare R2"],
                ["b2", "Backblaze B2"],
                ["aws", "AWS S3"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => applyPreset(id)}
                className="rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[10px] text-zinc-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
              >
                {label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className={labelCls}>Endpoint URL (leave blank for AWS S3)</label>
              <input
                className={`${inputCls} font-mono`}
                value={value.endpoint}
                onChange={(e) => onChange({ ...value, endpoint: e.target.value })}
                placeholder="https://<account>.r2.cloudflarestorage.com"
                autoComplete="off"
              />
            </div>
            <div>
              <label className={labelCls}>Bucket *</label>
              <input
                className={`${inputCls} font-mono`}
                value={value.bucket}
                onChange={(e) => onChange({ ...value, bucket: e.target.value })}
                placeholder="my-archives"
                autoComplete="off"
              />
            </div>
            <div>
              <label className={labelCls}>Region</label>
              <input
                className={`${inputCls} font-mono`}
                value={value.region}
                onChange={(e) => onChange({ ...value, region: e.target.value })}
                placeholder="auto / us-east-1"
                autoComplete="off"
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>
                {allowPut ? "Object key / prefix (optional)" : "Folder prefix inside bucket (optional)"}
              </label>
              <input
                className={`${inputCls} font-mono`}
                value={value.key}
                onChange={(e) => onChange({ ...value, key: e.target.value })}
                placeholder={keyPlaceholder}
                autoComplete="off"
              />
            </div>
            <div>
              <label className={labelCls}>Access key ID *</label>
              <input
                className={`${inputCls} font-mono`}
                value={value.accessKeyId}
                onChange={(e) => onChange({ ...value, accessKeyId: e.target.value })}
                autoComplete="off"
              />
            </div>
            <div>
              <label className={labelCls}>Secret access key *</label>
              <input
                type="password"
                className={`${inputCls} font-mono`}
                value={value.secretAccessKey}
                onChange={(e) => onChange({ ...value, secretAccessKey: e.target.value })}
                autoComplete="off"
              />
            </div>
          </div>
          {!compact && (
            <p className="text-[11px] text-zinc-500">
              Secrets stay strictly in memory and are scrubbed from the sandbox on completion. Never written to the database.
            </p>
          )}
        </div>
      )}

      {activeMode === "rclone" && (
        <div className="space-y-2.5">
          <div>
            <label className={labelCls}>rclone.conf contents *</label>
            <textarea
              className={`${inputCls} font-mono`}
              rows={compact ? 3 : 4}
              value={value.rcConfig}
              onChange={(e) => onChange({ ...value, rcConfig: e.target.value })}
              placeholder={'[remote]\ntype = onedrive\ntoken = {"access_token":"..."}'}
              autoComplete="off"
            />
          </div>
          <div>
            <label className={labelCls}>Destination remote:path *</label>
            <input
              className={`${inputCls} font-mono`}
              value={value.rcDest}
              onChange={(e) => onChange({ ...value, rcDest: e.target.value })}
              placeholder="remote:Archives/LargeBundle"
              autoComplete="off"
            />
          </div>
          <p className="text-[11px] text-zinc-500">
            Works with OneDrive, Dropbox, MEGA, SFTP, Pixeldrain, Google Drive, and 70+ providers supported by rclone.
          </p>
        </div>
      )}

      {activeMode === "put" && allowPut && (
        <div className="space-y-2.5">
          <div>
            <label className={labelCls}>Pre-signed PUT URL *</label>
            <input
              className={`${inputCls} font-mono`}
              value={value.putUrl}
              onChange={(e) => onChange({ ...value, putUrl: e.target.value })}
              placeholder="https://bucket.s3.amazonaws.com/file.zip?X-Amz-Signature=…"
              autoComplete="off"
            />
          </div>
          <div>
            <label className={labelCls}>Extra headers (optional, one per line)</label>
            <textarea
              className={`${inputCls} font-mono`}
              rows={2}
              value={value.putHeaders}
              onChange={(e) => onChange({ ...value, putHeaders: e.target.value })}
              placeholder="x-ms-blob-type: BlockBlob"
            />
          </div>
        </div>
      )}
    </div>
  );
}
