"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  CloudUpload,
  Download,
  FolderArchive,
  Infinity as InfinityIcon,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  ACTIVE_STATUSES,
  formatBytes,
  formatDuration,
  formatSpeed,
  toFallbackSnapshot,
  type ClientJob,
  type CloudDestination,
} from "@/lib/client-types";
import {
  CloudDestFields,
  cloudFormToDestination,
  createDefaultCloudForm,
  type CloudFormState,
} from "./cloud-dest-fields";

const STATUS_META: Record<
  string,
  { label: string; cls: string; dot: string; spin?: boolean }
> = {
  queued: {
    label: "Queued",
    cls: "border-white/10 bg-white/[0.04] text-zinc-300",
    dot: "bg-zinc-400",
  },
  running: {
    label: "Executing",
    cls: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    dot: "bg-emerald-400 animate-pulse",
  },
  cycling: {
    label: "Cycling clock",
    cls: "border-amber-500/35 bg-amber-500/15 text-amber-200",
    dot: "bg-amber-400",
    spin: true,
  },
  paused: {
    label: "Paused · $0/hr",
    cls: "border-amber-500/30 bg-amber-500/10 text-amber-300",
    dot: "bg-amber-400",
  },
  uploading: {
    label: "Uploading",
    cls: "border-sky-500/30 bg-sky-500/10 text-sky-300",
    dot: "bg-sky-400 animate-pulse",
  },
  ready: {
    label: "Ready",
    cls: "border-emerald-500/35 bg-emerald-500/15 text-emerald-200",
    dot: "bg-emerald-400",
  },
  delivered: {
    label: "Delivered",
    cls: "border-emerald-500/35 bg-emerald-500/15 text-emerald-200",
    dot: "bg-emerald-400",
  },
  failed: {
    label: "Failed",
    cls: "border-rose-500/30 bg-rose-500/10 text-rose-300",
    dot: "bg-rose-400",
  },
  cancelled: {
    label: "Cancelled",
    cls: "border-white/10 bg-white/[0.03] text-zinc-400",
    dot: "bg-zinc-500",
  },
  closed: {
    label: "Closed",
    cls: "border-white/10 bg-white/[0.03] text-zinc-400",
    dot: "bg-zinc-500",
  },
};

type StepDef = {
  id: string;
  tool: string;
  label: string;
  state: "done" | "active" | "pending" | "paused" | "error";
  detail?: string;
};

function computeSteps(job: ClientJob): StepDef[] {
  const logs = job.logs;
  const p = job.progress;
  const isRelay = job.deliveryMode === "relay";
  const active = ACTIVE_STATUSES.includes(job.status);
  const failed = job.status === "failed";
  const paused = job.status === "paused";
  const finished = job.status === "ready" || job.status === "delivered";

  const order = isRelay
    ? ["boot", "tools", "download", "relay", "done"]
    : ["boot", "tools", "download", "extract", "bundle", "done"];

  let curPhase = p?.phase ?? "boot";
  if (finished) curPhase = "done";
  else if (logs.includes("Final artifact ready") || logs.includes("All ") && logs.includes("relayed")) {
    curPhase = "done";
  } else if (curPhase === "boot" && logs.includes("is up")) {
    curPhase = "tools";
  }
  const curIdx = Math.max(0, order.indexOf(curPhase === "paused" || curPhase === "failed" ? "download" : curPhase));

  const stateFor = (phase: string): StepDef["state"] => {
    const idx = order.indexOf(phase);
    if (finished) return "done";
    if (idx < curIdx) return "done";
    if (idx === curIdx) {
      if (failed) return "error";
      if (paused) return "paused";
      if (active) return "active";
    }
    return "pending";
  };

  const total = p?.totalVolumes || job.manifest?.entries.length || 1;
  const done = p?.completedVolumes || 0;
  const relayed = p?.relayedVolumes || 0;
  const failedVols = p?.failedVolumes || 0;

  const list: StepDef[] = [
    {
      id: "boot",
      tool: "boot_sandbox",
      label: job.sandboxId ? `Sandbox ${job.sandboxId.slice(0, 12)}…` : "Provision E2B sandbox",
      state: job.sandboxId ? "done" : stateFor("boot"),
      detail: job.endlessMode ? `Cycle #${job.cycleCount} · ${job.windowMinutes}m window` : `${job.windowMinutes}m TTL`,
    },
    {
      id: "tools",
      tool: "install_toolchain",
      label: isRelay ? "7-Zip + rclone" : job.sourceType === "rar" ? "7-Zip (RAR5) + curl" : `7-Zip + ${job.client || "qBittorrent"}`,
      state: logs.includes("7-Zip installed") || logs.includes("7-Zip ready") || curIdx > 1 ? "done" : stateFor("tools"),
    },
    {
      id: "download",
      tool: job.sourceType === "rar" ? "download_volumes" : "fetch_torrent",
      label:
        job.sourceType === "rar"
          ? `Fetch ${total} archive volume${total === 1 ? "" : "s"}`
          : `Download ${job.sourceType}`,
      state:
        failedVols > 0 && paused
          ? "error"
          : finished || curIdx > 2
            ? "done"
            : stateFor("download"),
      detail:
        job.sourceType === "rar"
          ? `${done}/${total} done${failedVols ? ` · ${failedVols} failed` : ""}${
              p?.downloadedBytes ? ` · ${formatBytes(p.downloadedBytes)}` : ""
            }`
          : p?.torrentPct !== null && p?.torrentPct !== undefined
            ? `${p.torrentPct.toFixed(1)}% · ${formatSpeed(p.speedBytesPerSec)}`
            : undefined,
    },
  ];

  if (isRelay) {
    list.push({
      id: "relay",
      tool: "stream_cloud_relay",
      label: "Stream batches to cloud & free disk",
      state: job.status === "delivered" ? "done" : p?.phase === "relay" ? "active" : stateFor("relay"),
      detail: `${relayed}/${total} relayed${job.manifest?.relayDestLabel ? ` → ${job.manifest.relayDestLabel}` : ""}`,
    });
  } else {
    list.push(
      {
        id: "extract",
        tool: "extract_archives",
        label: "Extract archive set(s) with 7-Zip",
        state: finished || curIdx > 3 ? "done" : stateFor("extract"),
      },
      {
        id: "bundle",
        tool: "prepare_artifact",
        label:
          job.manifest?.bundleMode === "folder"
            ? "Stage raw extracted folder"
            : "Package single deliverable",
        state: finished ? "done" : stateFor("bundle"),
        detail: job.resultName ? `${job.resultName} (${formatBytes(job.resultSize)})` : undefined,
      },
    );
  }

  return list;
}

export function ExecutionCard({
  job,
  apiKey,
  hasSavedApiKey = false,
  onOpenSettings,
  onOpenInspector,
  onPause,
  onResume,
  onHandoff,
  onStop,
  onUpload,
  onRefresh,
  busyAction,
  actionError,
  tickWarning,
}: {
  job: ClientJob;
  apiKey: string;
  hasSavedApiKey?: boolean;
  onOpenSettings: () => void;
  onOpenInspector: (tab: "terminal" | "telemetry" | "volumes") => void;
  onPause: () => void;
  onResume: (opts?: { relayDest?: CloudDestination; password?: string }) => void;
  onHandoff: (opts?: { relayDest?: CloudDestination; password?: string }) => void;
  onStop: () => void;
  onUpload: (dest: CloudDestination) => void;
  onRefresh?: () => void;
  busyAction: string | null;
  actionError: string | null;
  tickWarning?: string | null;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showCloudUpload, setShowCloudUpload] = useState(false);
  const [showResumeForm, setShowResumeForm] = useState(false);
  const [resumePassword, setResumePassword] = useState("");
  const [uploadForm, setUploadForm] = useState<CloudFormState>(() => createDefaultCloudForm("gdrive"));
  const [relayResumeForm, setRelayResumeForm] = useState<CloudFormState>(() =>
    createDefaultCloudForm("gdrive"),
  );

  const active = ACTIVE_STATUSES.includes(job.status);

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);

  const meta = STATUS_META[job.status] ?? STATUS_META.queued;
  const steps = useMemo(() => computeSteps(job), [job]);
  const p = job.progress;
  const totalVols = p?.totalVolumes || job.manifest?.entries.length || 0;
  const doneVols = p?.completedVolumes || 0;
  const relayedVols = p?.relayedVolumes || 0;
  const failedVols = p?.failedVolumes || 0;

  const pct = useMemo(() => {
    if (job.status === "ready" || job.status === "delivered") return 100;
    if (job.sourceType !== "rar" && p?.torrentPct !== null && p?.torrentPct !== undefined) {
      return Math.min(100, Math.max(0, p.torrentPct));
    }
    if (totalVols > 0) {
      return Math.min(100, Math.round((doneVols / totalVols) * 100));
    }
    return 0;
  }, [job.status, job.sourceType, p?.torrentPct, totalVols, doneVols]);

  const rotateAtMin = job.manifest?.rotateAtMinutes ?? Math.max(3, job.windowMinutes - 5);
  const cycleElapsedSec = job.cycleStartedAt && active
    ? Math.max(0, Math.floor((nowMs - new Date(job.cycleStartedAt).getTime()) / 1000))
    : 0;
  const nextRotateSec = Math.max(0, rotateAtMin * 60 - cycleElapsedSec);
  const totalElapsedSec = job.totalRuntimeSec + cycleElapsedSec;

  const isRelayDelivered = job.deliveryMode === "relay" && job.status === "delivered";
  const hasSandboxArtifact =
    (job.status === "ready" || job.status === "delivered") &&
    Boolean(job.resultPath) &&
    !isRelayDelivered;
  const canPause = (job.status === "running" || job.status === "uploading") && Boolean(job.sandboxId);
  const canResume =
    (job.status === "paused" || job.status === "failed") && Boolean(job.sandboxId);
  const needsResumeSecrets = Boolean(
    job.manifest?.deliveryMode === "relay" || job.manifest?.hasPassword,
  );

  const hasKey = Boolean(apiKey.trim() || hasSavedApiKey);

  function triggerResume(kind: "resume" | "handoff") {
    if (!hasKey) {
      onOpenSettings();
      return;
    }
    if (needsResumeSecrets && !showResumeForm) {
      setShowResumeForm(true);
      return;
    }
    const payload = {
      password: resumePassword || undefined,
      relayDest:
        job.manifest?.deliveryMode === "relay"
          ? cloudFormToDestination(relayResumeForm)
          : undefined,
    };
    if (kind === "resume") onResume(payload);
    else onHandoff(payload);
    setShowResumeForm(false);
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-white/[0.09] bg-[#121216]">
      {/* Top status bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-white/[0.02] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-xs font-semibold text-zinc-100" title={job.sourceLabel}>
              {job.sourceLabel}
            </span>
            {job.endlessMode && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                <InfinityIcon className="h-2.5 w-2.5 text-emerald-400" />
                C{job.cycleCount}
              </span>
            )}
          </div>
          <p className="mt-0.5 font-mono text-[10px] text-zinc-500">
            {job.sourceType.toUpperCase()}
            {job.deliveryMode === "relay" ? " · CLOUD RELAY" : " · SANDBOX EXTRACT"}
            {totalElapsedSec > 0 ? ` · ${formatDuration(totalElapsedSec)} total` : ""}
            {active && job.endlessMode ? ` · auto-cycle in ${formatDuration(nextRotateSec)}` : ""}
          </p>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${meta.cls}`}
        >
          {meta.spin ? (
            <RefreshCw className="h-3 w-3 animate-spin" />
          ) : (
            <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
          )}
          {meta.label}
        </span>
      </div>

      <div className="space-y-4 p-4">
        {/* Progress bar + live stats */}
        {(active || job.status === "paused" || job.status === "ready" || job.status === "delivered") && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-zinc-200">
                {job.status === "cycling"
                  ? "Snapshotting sandbox & resetting E2B 1-hour runtime window…"
                  : job.sourceType === "rar" && totalVols > 0
                    ? `${doneVols} / ${totalVols} volumes downloaded${
                        job.deliveryMode === "relay" ? ` (${relayedVols} relayed)` : ""
                      }`
                    : p?.torrentState
                      ? `Torrent: ${p.torrentState} (${pct.toFixed(1)}%)`
                      : `${pct}% complete`}
              </span>
              <span className="font-mono text-[11px] text-zinc-400">
                {p && p.speedBytesPerSec > 0 && active ? `${formatSpeed(p.speedBytesPerSec)}` : ""}
                {p?.etaSeconds && active ? ` · ETA ${formatDuration(p.etaSeconds)}` : ""}
                {!active && p?.downloadedBytes ? formatBytes(p.downloadedBytes) : ""}
              </span>
            </div>

            <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className={`h-full rounded-full transition-all duration-500 ${
                  job.status === "cycling" || job.status === "paused"
                    ? "bg-amber-400"
                    : job.status === "uploading" || job.progress?.phase === "relay"
                      ? "bg-sky-400"
                      : "bg-emerald-500"
                }`}
                style={{ width: `${Math.max(active ? 4 : 0, pct)}%` }}
              />
            </div>

            {p?.activeFiles && p.activeFiles.length > 0 && active && (
              <p className="truncate font-mono text-[10px] text-zinc-500">
                Active: {p.activeFiles.join(", ")}
              </p>
            )}
          </div>
        )}

        {/* Structured Agent Step Trace */}
        <ol className="space-y-2 rounded-xl border border-white/[0.06] bg-[#09090b]/80 p-3">
          {steps.map((s) => (
            <li key={s.id} className="flex items-start gap-2.5 text-xs">
              <span className="mt-0.5 shrink-0">
                {s.state === "done" && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                {s.state === "active" && <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />}
                {s.state === "paused" && <Pause className="h-3.5 w-3.5 text-amber-400" />}
                {s.state === "error" && <AlertCircle className="h-3.5 w-3.5 text-rose-400" />}
                {s.state === "pending" && <Circle className="h-3.5 w-3.5 text-zinc-700" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-2">
                  <code className="font-mono text-[10px] text-zinc-500">{s.tool}</code>
                  <span
                    className={
                      s.state === "pending" ? "text-zinc-500" : "font-medium text-zinc-200"
                    }
                  >
                    {s.label}
                  </span>
                </div>
                {s.detail && <p className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">{s.detail}</p>}
              </div>
            </li>
          ))}
        </ol>

        {/* Serverless heartbeat notice if browser is keeping a job synced */}
        {active && job.serverTracked === false && !hasKey && (
          <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-[11px] text-amber-200">
            Server restarted or running in serverless mode.{" "}
            <button type="button" onClick={onOpenSettings} className="font-medium underline">
              Enter your E2B key
            </button>{" "}
            so live polling and 1-hour pause/resume cycling can continue automatically.
          </div>
        )}

        {/* Errors */}
        {(job.error || actionError) && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-rose-200">
            {actionError ?? job.error}
          </div>
        )}

        {tickWarning && active && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2 text-[11px] text-amber-200">
            <span>Sandbox sync retry: {tickWarning}</span>
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                className="inline-flex items-center gap-1 rounded-md border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-100 hover:bg-amber-500/25"
              >
                <RefreshCw className="h-2.5 w-2.5" /> Retry sync
              </button>
            )}
          </div>
        )}

        {/* Optional secret re-entry drawer for Relay/Password resume */}
        {showResumeForm && (
          <div className="space-y-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.04] p-3.5">
            <p className="text-xs font-medium text-amber-200">
              Re-enter in-memory credentials to resume (never stored on disk)
            </p>
            {job.manifest?.hasPassword && (
              <div>
                <label className="mb-1 block text-[11px] text-zinc-400">Archive password</label>
                <input
                  type="password"
                  value={resumePassword}
                  onChange={(e) => setResumePassword(e.target.value)}
                  className="w-full rounded-lg border border-white/10 bg-[#09090b] px-3 py-2 text-xs text-zinc-100"
                  placeholder="Password"
                />
              </div>
            )}
            {job.manifest?.deliveryMode === "relay" && (
              <CloudDestFields
                value={relayResumeForm}
                onChange={setRelayResumeForm}
                allowPut={false}
                compact
              />
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => triggerResume("resume")}
                disabled={busyAction !== null}
                className="rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
              >
                Confirm Resume
              </button>
              <button
                type="button"
                onClick={() => setShowResumeForm(false)}
                className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-zinc-400 hover:text-zinc-200"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Cloud Relay Delivered Banner */}
        {isRelayDelivered && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.08] p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
              Cloud Relay Complete
            </p>
            <p className="mt-1 text-sm font-semibold text-zinc-100">
              {relayedVols || totalVols} item{(relayedVols || totalVols) === 1 ? "" : "s"} delivered to{" "}
              <span className="font-mono text-emerald-300">{job.deliveredTo}</span>
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              {p?.downloadedBytes ? `${formatBytes(p.downloadedBytes)} transferred · ` : ""}
              {job.cycleCount} runtime cycle{job.cycleCount === 1 ? "" : "s"} · Sandbox destroyed automatically ($0 ongoing compute).
            </p>
          </div>
        )}

        {/* Sandbox Final Artifact Panel */}
        {hasSandboxArtifact && (
          <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.07] p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
                  {p?.isFolderResult ? "Extracted folder ready" : "Final deliverable ready"}
                </p>
                <p className="mt-0.5 break-all font-mono text-sm font-semibold text-zinc-100">
                  {job.resultName}
                </p>
                <p className="mt-0.5 text-xs text-zinc-400">
                  {formatBytes(job.resultSize)}
                  {p?.resultFileCount ? ` · ${p.resultFileCount} file${p.resultFileCount === 1 ? "" : "s"}` : ""}
                  {job.endlessMode
                    ? " · Auto-pauses when idle ($0/hr compute, wakes on download)"
                    : job.expiresAt
                      ? ` · Held until ${new Date(job.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                      : ""}
                </p>
              </div>
              {job.status === "delivered" && job.deliveredTo && (
                <span className="rounded-lg bg-emerald-500/20 px-2.5 py-1 font-mono text-[10px] text-emerald-200">
                  Uploaded → {job.deliveredTo}
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              {!p?.isFolderResult && (
                <form method="post" action={`/api/jobs/${job.id}/download`}>
                  <input type="hidden" name="apiKey" value={apiKey} />
                  <input
                    type="hidden"
                    name="fallbackJob"
                    value={JSON.stringify(toFallbackSnapshot(job))}
                  />
                  <button
                    type="submit"
                    onClick={(e) => {
                      if (!hasKey) {
                        e.preventDefault();
                        onOpenSettings();
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download ({formatBytes(job.resultSize)})
                  </button>
                </form>
              )}

              <button
                type="button"
                onClick={() => setShowCloudUpload((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.05] px-3.5 py-2 text-xs font-medium text-zinc-100 transition hover:bg-white/[0.1]"
              >
                <CloudUpload className="h-3.5 w-3.5 text-sky-400" />
                {showCloudUpload ? "Hide cloud upload" : "Send to Google Drive / S3"}
              </button>

              <button
                type="button"
                disabled={busyAction !== null}
                onClick={onStop}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-2 text-xs text-zinc-400 transition hover:border-rose-500/40 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Destroy sandbox
              </button>
            </div>

            {showCloudUpload && (
              <div className="space-y-3 rounded-xl border border-white/10 bg-[#121216] p-3.5">
                <CloudDestFields
                  value={uploadForm}
                  onChange={setUploadForm}
                  allowPut={!p?.isFolderResult}
                  keyPlaceholder={job.resultName ?? "download"}
                />
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => {
                    if (!hasKey) {
                      onOpenSettings();
                      return;
                    }
                    onUpload(cloudFormToDestination(uploadForm));
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-sky-400 disabled:opacity-50"
                >
                  <CloudUpload className="h-3.5 w-3.5" />
                  {busyAction === "upload" ? "Starting upload…" : "Start direct sandbox upload"}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Controls Footer */}
        <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
          {canPause && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => {
                if (!hasKey) onOpenSettings();
                else onPause();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
            >
              <Pause className="h-3 w-3" />
              {busyAction === "pause" ? "Pausing…" : "Pause ($0/hr)"}
            </button>
          )}

          {canResume && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => triggerResume("resume")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
            >
              <Play className="h-3 w-3 fill-current" />
              {busyAction === "resume"
                ? "Waking snapshot…"
                : failedVols > 0
                  ? `Retry ${failedVols} failed part${failedVols === 1 ? "" : "s"}`
                  : "Resume snapshot"}
            </button>
          )}

          {(job.status === "failed" || job.status === "paused" || job.status === "cancelled") &&
            job.manifest && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => triggerResume("handoff")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-zinc-300 transition hover:bg-white/[0.08] disabled:opacity-50"
                title="Start a brand-new sandbox continuing strictly from remaining volumes"
              >
                <RotateCcw className="h-3 w-3" />
                {busyAction === "handoff" ? "Handing off…" : "Fresh sandbox handoff"}
              </button>
            )}

          {active && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={onStop}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs text-zinc-400 transition hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-50"
            >
              <Trash2 className="h-3 w-3" />
              {busyAction === "stop" ? "Stopping…" : "Cancel & destroy"}
            </button>
          )}

          <div className="ml-auto flex items-center gap-1.5">
            {onRefresh && job.sandboxId && active && (
              <button
                type="button"
                onClick={onRefresh}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
                title="Sync state directly from E2B sandbox now"
              >
                <RefreshCw className="h-3 w-3" />
                Sync
              </button>
            )}
            {totalVols > 1 && (
              <button
                type="button"
                onClick={() => onOpenInspector("volumes")}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
              >
                <FolderArchive className="h-3.5 w-3.5" />
                Volumes ({doneVols}/{totalVols})
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenInspector("terminal")}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-100"
            >
              <Terminal className="h-3.5 w-3.5" />
              Terminal
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
