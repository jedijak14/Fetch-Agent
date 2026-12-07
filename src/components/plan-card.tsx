"use client";

import { useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Cpu,
  HardDrive,
  Infinity as InfinityIcon,
  KeyRound,
  Lock,
  Play,
  SlidersHorizontal,
} from "lucide-react";
import type { BundleMode, CloudDestination, DeliveryMode, TorrentClient } from "@/lib/client-types";
import { isGoogleDriveUrl, parseGoogleDriveFolderInput } from "@/lib/gdrive";
import type { ActiveSelection } from "./archive-sets-card";
import {
  CloudDestFields,
  cloudFormToDestination,
  createDefaultCloudForm,
  readSavedGDriveToken,
  writeSavedGDriveToken,
  type CloudFormMode,
  type CloudFormState,
} from "./cloud-dest-fields";

export type LaunchPayload = {
  selection: ActiveSelection;
  client: TorrentClient;
  password: string;
  customHeaders: string;
  gdriveToken: string;
  endlessMode: boolean;
  windowMinutes: number;
  concurrency: number;
  bundleMode: BundleMode;
  deliveryMode: DeliveryMode;
  relayWatermarkMb: number;
  relayExtractSingle: boolean;
  relayDest: CloudDestination | null;
  volumeName: string;
};

const selectCls =
  "w-full rounded-lg border border-white/10 bg-[#09090b] px-3 py-2 text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/15";
const labelCls = "mb-1 block text-[11px] font-medium text-zinc-400";

export function PlanCard({
  selection,
  apiKey,
  hasSavedApiKey = false,
  savedKeyHint = null,
  onOpenSettings,
  defaultEndless,
  defaultWindow,
  defaultConcurrency,
  defaultDeliveryMode = "sandbox",
  defaultCloudMode = "gdrive",
  onLaunch,
  launching,
  error,
}: {
  selection: ActiveSelection;
  apiKey: string;
  hasSavedApiKey?: boolean;
  savedKeyHint?: string | null;
  onOpenSettings: () => void;
  defaultEndless: boolean;
  defaultWindow: number;
  defaultConcurrency: number;
  defaultDeliveryMode?: DeliveryMode;
  defaultCloudMode?: CloudFormMode;
  onLaunch: (payload: LaunchPayload) => void;
  launching: boolean;
  error: string | null;
}) {
  const isRar = selection.type === "rar";
  const gdriveCount = selection.urls.filter((u) => isGoogleDriveUrl(u)).length;
  const hasGDriveSource = isRar && gdriveCount > 0;
  const isHugeHint = isRar && selection.urls.length >= 12;

  const [endlessMode, setEndlessMode] = useState(defaultEndless);
  const [windowMinutes, setWindowMinutes] = useState(defaultWindow);
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>(defaultDeliveryMode);
  const [concurrency, setConcurrency] = useState(defaultConcurrency);
  const [bundleMode, setBundleMode] = useState<BundleMode>("auto");
  const [client, setClient] = useState<TorrentClient>("qbittorrent");
  const [password, setPassword] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customHeaders, setCustomHeaders] = useState("");
  const [gdriveToken, setGdriveToken] = useState(() => readSavedGDriveToken());
  const [volumeName, setVolumeName] = useState("");
  const [relayWatermarkMb, setRelayWatermarkMb] = useState(3072);
  const [relayExtractSingle, setRelayExtractSingle] = useState(false);
  const [cloudForm, setCloudForm] = useState<CloudFormState>(() =>
    createDefaultCloudForm(defaultCloudMode),
  );

  const rotateAt =
    windowMinutes <= 15
      ? Math.max(3, windowMinutes - 2)
      : windowMinutes <= 60
        ? Math.min(windowMinutes - 5, 53)
        : windowMinutes - 10;

  const relayDestSummary =
    cloudForm.mode === "gdrive"
      ? `Google Drive (${parseGoogleDriveFolderInput(cloudForm.gdFolder).label})`
      : cloudForm.mode === "s3"
        ? `S3/R2 (${cloudForm.bucket || "bucket"})`
        : `rclone (${cloudForm.rcDest || "remote"})`;

  const steps: string[] = [
    `Boot E2B sandbox (${windowMinutes}m window${
      endlessMode ? `, auto-pause & resume every ${rotateAt}m → ∞ runtime` : ", single-shot"
    })`,
    isRar
      ? hasGDriveSource
        ? `Write ${selection.urls.length}-item manifest.tsv & fetch directly (${gdriveCount} Google Drive link${gdriveCount === 1 ? "" : "s"} with large-file confirm bypass + real filenames) at ${concurrency}× concurrency`
        : `Write ${selection.urls.length}-volume manifest.tsv to disk (no ARG_MAX limit) & fetch at ${concurrency}× concurrency with byte-range resume`
      : `Start ${client === "aria2" ? "aria2c" : "qBittorrent (aria2 fallback)"} with resumable fastresume state`,
    deliveryMode === "relay"
      ? `Stream completed files directly to ${relayDestSummary} whenever free disk < ${(relayWatermarkMb / 1024).toFixed(1)} GB`
      : isRar
        ? `Extract any .rar / .7z archive sets with 7-Zip (freeing volumes immediately) and preserve direct files as-is`
        : `Unpack any nested .rar archives inside the downloaded torrent`,
    deliveryMode === "relay"
      ? `Verify cloud transfer, scrub credentials & destroy sandbox automatically`
      : bundleMode === "folder"
        ? `Keep raw extracted folder (zero extra ZIP disk) ready for Google Drive / S3 sync`
        : `Deliver single file (${bundleMode === "compressed" ? "fast ZIP -mx=1" : "instant store ZIP -mx=0"}, delete-as-added for 1× peak disk)`,
  ];

  function handleSubmit() {
    onLaunch({
      selection,
      client,
      password,
      customHeaders,
      gdriveToken,
      endlessMode,
      windowMinutes,
      concurrency,
      bundleMode,
      deliveryMode,
      relayWatermarkMb,
      relayExtractSingle,
      relayDest: deliveryMode === "relay" ? cloudFormToDestination(cloudForm) : null,
      volumeName,
    });
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-white/[0.09] bg-[#121216] shadow-lg shadow-black/20">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-white/[0.02] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-emerald-500/15 text-emerald-400">
            <Cpu className="h-3 w-3" />
          </span>
          <span className="text-xs font-semibold text-zinc-100">Execution Plan</span>
          <span className="truncate font-mono text-[11px] text-zinc-400">
            · {isRar ? `${selection.urls.length} volume${selection.urls.length === 1 ? "" : "s"}` : selection.type} ·{" "}
            {selection.label}
          </span>
        </div>
        {endlessMode && (
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
            <InfinityIcon className="h-3 w-3" /> Endless Mode
          </span>
        )}
      </div>

      <div className="space-y-4 p-4">
        {/* Numbered Strategy */}
        <ol className="space-y-1.5 rounded-xl border border-white/[0.06] bg-[#09090b]/80 p-3.5">
          {steps.map((s, i) => (
            <li key={i} className="flex items-start gap-2.5 text-xs text-zinc-300">
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-white/[0.06] font-mono text-[10px] text-zinc-400">
                {i + 1}
              </span>
              <span className="leading-relaxed">{s}</span>
            </li>
          ))}
        </ol>

        {selection.missingPartsCount > 0 && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2.5 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>
              Sequence gap detected ({selection.missingPartsCount} missing part
              {selection.missingPartsCount === 1 ? "" : "s"}). You can still download the available parts, or paste
              the missing link(s) into the composer first.
            </span>
          </div>
        )}

        {/* Delivery Mode Selector (Sandbox Extract vs Cloud Relay 100GB+) */}
        <div>
          <label className={labelCls}>Delivery Strategy</label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setDeliveryMode("sandbox")}
              className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition ${
                deliveryMode === "sandbox"
                  ? "border-emerald-500/45 bg-emerald-500/[0.07]"
                  : "border-white/[0.08] bg-[#09090b]/60 hover:border-white/15"
              }`}
            >
              <HardDrive
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  deliveryMode === "sandbox" ? "text-emerald-400" : "text-zinc-500"
                }`}
              />
              <div>
                <p className="text-xs font-medium text-zinc-100">Sandbox Extract</p>
                <p className="mt-0.5 text-[11px] text-zinc-400">
                  Unpack inside E2B &amp; download or upload once done. Best for archives under ~10–20 GB.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setDeliveryMode("relay")}
              className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition ${
                deliveryMode === "relay"
                  ? "border-sky-500/45 bg-sky-500/[0.07]"
                  : "border-white/[0.08] bg-[#09090b]/60 hover:border-white/15"
              }`}
            >
              <CloudUpload
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  deliveryMode === "relay" ? "text-sky-400" : "text-zinc-500"
                }`}
              />
              <div>
                <div className="flex items-center gap-1.5">
                  <p className="text-xs font-medium text-zinc-100">Cloud Relay</p>
                  <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-sky-300">
                    100GB+
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-zinc-400">
                  Stream batches directly to Google Drive, S3, R2, or B2 &amp; clear disk continuously.
                </p>
              </div>
            </button>
          </div>
          {isHugeHint && deliveryMode === "sandbox" && (
            <p className="mt-1.5 text-[11px] text-sky-300/80">
              Tip: {selection.urls.length} volumes selected. If total size exceeds your sandbox&apos;s disk (~10–25 GB Hobby), switch to{" "}
              <button
                type="button"
                onClick={() => setDeliveryMode("relay")}
                className="font-medium underline underline-offset-2 hover:text-sky-200"
              >
                Cloud Relay
              </button>{" "}
              or mount a persistent E2B Volume below.
            </p>
          )}
        </div>

        {/* Optional private/quota-safe Google Drive source note */}
        {hasGDriveSource && (
          <div className="space-y-2 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.04] p-3">
            <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
              <span className="font-medium text-emerald-300">
                Direct Google Drive mode active ({gdriveCount} link{gdriveCount === 1 ? "" : "s"})
              </span>
              <span className="font-mono text-[10px] text-zinc-400">
                Auto virus-scan bypass · gdown fallback
              </span>
            </div>
            <p className="text-[11px] text-zinc-400">
              Public links work with no token. For <strong className="text-zinc-200">private</strong> or{" "}
              <strong className="text-zinc-200">quota-limited</strong> Drive files, paste an optional Google OAuth token below (stays strictly in memory):
            </p>
            <input
              type="password"
              value={gdriveToken}
              onChange={(e) => {
                setGdriveToken(e.target.value);
                writeSavedGDriveToken(e.target.value);
              }}
              placeholder="Optional: ya29.a0… or rclone authorize JSON (leave blank for public links)"
              autoComplete="off"
              className="w-full rounded-lg border border-white/10 bg-[#09090b] px-3 py-1.5 font-mono text-[11px] text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none"
            />
          </div>
        )}

        {/* Cloud Relay Destination Form */}
        {deliveryMode === "relay" && (
          <div className="space-y-3 rounded-xl border border-sky-500/25 bg-sky-500/[0.04] p-3.5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-sky-200">Cloud Relay Destination (streamed in batches)</p>
              <span className="font-mono text-[10px] text-sky-300/70">rclone multipart</span>
            </div>
            <CloudDestFields
              value={cloudForm}
              onChange={setCloudForm}
              allowPut={false}
              keyPlaceholder={selection.label.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60)}
              compact
            />
            <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2">
              <div>
                <label className={labelCls}>Flush disk when free space &lt;</label>
                <select
                  className={selectCls}
                  value={relayWatermarkMb}
                  onChange={(e) => setRelayWatermarkMb(Number(e.target.value))}
                >
                  <option value={1536}>1.5 GB free (small disks)</option>
                  <option value={3072}>3.0 GB free (recommended)</option>
                  <option value={5120}>5.0 GB free (large parts)</option>
                  <option value={10240}>10 GB free (Pro / Volume)</option>
                </select>
              </div>
              <div className="flex items-end pb-1.5">
                <label className="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-300">
                  <input
                    type="checkbox"
                    checked={relayExtractSingle}
                    onChange={(e) => setRelayExtractSingle(e.target.checked)}
                    className="h-3.5 w-3.5 accent-sky-400"
                  />
                  Extract standalone (non-split) archives before upload
                </label>
              </div>
            </div>
          </div>
        )}

        {/* Primary Controls Row */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className={labelCls}>Runtime Cycle Window</label>
            <select
              className={selectCls}
              value={windowMinutes}
              onChange={(e) => setWindowMinutes(Number(e.target.value))}
            >
              <option value={30}>30m cycle</option>
              <option value={58}>58m (Hobby max · rotate @ 53m)</option>
              <option value={180}>3h (Pro · rotate @ 2h 50m)</option>
              <option value={720}>12h (Pro)</option>
              <option value={1440}>24h (Pro max)</option>
            </select>
          </div>

          {isRar ? (
            <div>
              <label className={labelCls}>Parallel Downloads</label>
              <select
                className={selectCls}
                value={concurrency}
                onChange={(e) => setConcurrency(Number(e.target.value))}
              >
                <option value={1}>1× sequential (strict hosts)</option>
                <option value={2}>2× gentle</option>
                <option value={3}>3× balanced (default)</option>
                <option value={4}>4× fast</option>
                <option value={6}>6× maximum</option>
              </select>
            </div>
          ) : (
            <div>
              <label className={labelCls}>Torrent Engine</label>
              <select
                className={selectCls}
                value={client}
                onChange={(e) => setClient(e.target.value as TorrentClient)}
              >
                <option value="qbittorrent">qBittorrent (aria2 fallback)</option>
                <option value="aria2">aria2c CLI (lightweight)</option>
              </select>
            </div>
          )}

          <div>
            <label className={labelCls}>
              <span className="inline-flex items-center gap-1">
                <Lock className="h-3 w-3 text-zinc-500" /> Archive Password
              </span>
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Optional"
              autoComplete="off"
              className={selectCls}
            />
          </div>
        </div>

        {/* Endless mode inline toggle + Advanced toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
            <input
              type="checkbox"
              checked={endlessMode}
              onChange={(e) => setEndlessMode(e.target.checked)}
              className="h-3.5 w-3.5 accent-emerald-500"
            />
            <span>
              Auto pause &amp; resume past 1h limit{" "}
              <span className="text-zinc-500">(resets E2B runtime clock)</span>
            </span>
          </label>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] text-zinc-400 transition hover:text-zinc-200"
          >
            <SlidersHorizontal className="h-3 w-3" />
            Advanced
            {showAdvanced ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          </button>
        </div>

        {showAdvanced && (
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-white/[0.06] bg-[#09090b]/80 p-3.5 sm:grid-cols-2">
            {deliveryMode === "sandbox" && (
              <div>
                <label className={labelCls}>Multi-file Output Mode</label>
                <select
                  className={selectCls}
                  value={bundleMode}
                  onChange={(e) => setBundleMode(e.target.value as BundleMode)}
                >
                  <option value="auto">Store ZIP (-mx=0, instant, 1× disk)</option>
                  <option value="compressed">Fast ZIP (-mx=1, slight shrink)</option>
                  <option value="folder">Raw folder (no ZIP, cloud upload only)</option>
                </select>
              </div>
            )}
            <div>
              <label className={labelCls}>E2B Persistent Volume Name (optional)</label>
              <input
                value={volumeName}
                onChange={(e) => setVolumeName(e.target.value)}
                placeholder="e.g. my-large-volume"
                autoComplete="off"
                className={`${selectCls} font-mono`}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>
                Custom HTTP Headers for Downloads (optional, one <code className="font-mono">Name: value</code> per line)
              </label>
              <textarea
                rows={2}
                value={customHeaders}
                onChange={(e) => setCustomHeaders(e.target.value)}
                placeholder={"Cookie: session=...\nAuthorization: Bearer ..."}
                autoComplete="off"
                className={`${selectCls} font-mono`}
              />
            </div>
          </div>
        )}

        {error && (
          <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </p>
        )}

        {/* Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
          {!apiKey.trim() && !hasSavedApiKey ? (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20"
            >
              <KeyRound className="h-3.5 w-3.5" />
              Add E2B API key to run
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              {apiKey.trim()
                ? "E2B key ready in memory"
                : `Account key ready (${savedKeyHint ?? "saved"})`}
            </span>
          )}

          <button
            type="button"
            disabled={launching}
            onClick={() => {
              if (!apiKey.trim() && !hasSavedApiKey) {
                onOpenSettings();
                return;
              }
              handleSubmit();
            }}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-xs font-semibold text-zinc-950 shadow-sm shadow-emerald-500/20 transition hover:bg-emerald-400 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            {launching ? "Starting agent…" : "Launch in E2B sandbox"}
          </button>
        </div>
      </div>
    </div>
  );
}
