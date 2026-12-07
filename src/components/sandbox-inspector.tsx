"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  CloudUpload,
  Copy,
  Download,
  FolderArchive,
  HardDrive,
  Infinity as InfinityIcon,
  Loader2,
  Play,
  Search,
  Terminal,
  X,
} from "lucide-react";
import {
  ACTIVE_STATUSES,
  formatBytes,
  formatDuration,
  formatSpeed,
  type ClientJob,
  type VolumeStateCode,
} from "@/lib/client-types";

export type InspectorTab = "terminal" | "telemetry" | "volumes";

function classifyLogLine(line: string): string {
  if (/\b(ERROR|FAIL)\b/.test(line)) return "text-rose-400";
  if (/\b(CYCLE|PAUSE|WARN|WARNING)\b/.test(line)) return "text-amber-300";
  if (/\b(RELAY|\[relay\])\b/.test(line)) return "text-sky-300";
  if (/\b(OK \[|DONE:|Final artifact ready|Upload finished|RESUME:)\b/.test(line))
    return "text-emerald-300";
  if (line.startsWith("---")) return "text-zinc-300 font-semibold";
  return "text-zinc-300/90";
}

export function SandboxInspector({
  job,
  tab,
  setTab,
  onClose,
  onRetryWithOverrides,
  busyAction,
}: {
  job: ClientJob | null;
  tab: InspectorTab;
  setTab: (t: InspectorTab) => void;
  onClose: () => void;
  onRetryWithOverrides: (overrides: Record<string, string>) => void;
  busyAction: string | null;
}) {
  const logRef = useRef<HTMLDivElement>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [logSearch, setLogSearch] = useState("");
  const [copied, setCopied] = useState(false);
  const [volFilter, setVolFilter] = useState<"all" | VolumeStateCode>("all");
  const [volQuery, setVolQuery] = useState("");
  const [urlOverrides, setUrlOverrides] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());

  const active = Boolean(job && ACTIVE_STATUSES.includes(job.status));

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);

  useEffect(() => {
    if (!autoScroll || tab !== "terminal") return;
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [job?.logs, autoScroll, tab]);

  const logLines = useMemo(() => {
    const raw = (job?.logs ?? "").split("\n");
    const q = logSearch.trim().toLowerCase();
    if (!q) return raw;
    return raw.filter((l) => l.toLowerCase().includes(q));
  }, [job?.logs, logSearch]);

  const volumeRows = useMemo(() => {
    const entries = job?.manifest?.entries ?? [];
    const p = job?.progress;
    const doneSet = new Set(p?.doneIds ?? []);
    const relayedSet = new Set(p?.relayedIds ?? []);
    const activeSet = new Set(p?.activeFiles ?? []);
    const failMap = new Map((p?.failedDetails ?? []).map((f) => [f.id, f]));

    return entries.map((e) => {
      const fail = failMap.get(e.id);
      let state: VolumeStateCode = "queued";
      if (relayedSet.has(e.id)) state = "relayed";
      else if (doneSet.has(e.id)) state = "done";
      else if (fail) state = "failed";
      else if (activeSet.has(e.name)) state = "downloading";
      return { ...e, state, reason: fail?.reason, attempts: fail?.attempts };
    });
  }, [job?.manifest?.entries, job?.progress]);

  const counts = useMemo(() => {
    const c = { all: volumeRows.length, done: 0, downloading: 0, queued: 0, relayed: 0, failed: 0 };
    for (const v of volumeRows) c[v.state]++;
    return c;
  }, [volumeRows]);

  const visibleVolumes = useMemo(() => {
    const q = volQuery.trim().toLowerCase();
    return volumeRows.filter((v) => {
      if (volFilter !== "all" && v.state !== volFilter) return false;
      if (q && !v.name.toLowerCase().includes(q) && !v.url.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [volumeRows, volFilter, volQuery]);

  async function copyLogs() {
    if (!job?.logs) return;
    await navigator.clipboard.writeText(job.logs).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  function downloadLogs() {
    if (!job?.logs) return;
    const blob = new Blob([job.logs], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `fetch-agent-${job.id.slice(0, 8)}.log`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const p = job?.progress;
  const diskPct =
    p?.diskTotalBytes && p.diskUsedBytes !== null
      ? Math.min(100, Math.round((p.diskUsedBytes / p.diskTotalBytes) * 100))
      : null;
  const memPct =
    p?.memTotalBytes && p.memUsedBytes !== null
      ? Math.min(100, Math.round((p.memUsedBytes / p.memTotalBytes) * 100))
      : null;

  const rotateAtMin = job?.manifest?.rotateAtMinutes ?? Math.max(3, (job?.windowMinutes ?? 58) - 5);
  const cycleElapsedSec =
    job?.cycleStartedAt && active
      ? Math.max(0, Math.floor((nowMs - new Date(job.cycleStartedAt).getTime()) / 1000))
      : 0;
  const cyclePct = job
    ? Math.min(100, Math.round((cycleElapsedSec / Math.max(60, rotateAtMin * 60)) * 100))
    : 0;

  return (
    <aside className="flex h-full flex-col border-l border-white/[0.07] bg-[#0c0c0f]">
      {/* Header + Tabs */}
      <div className="flex items-center justify-between border-b border-white/[0.07] px-3 py-2.5">
        <div className="flex items-center gap-1" role="tablist">
          {(
            [
              ["terminal", "Terminal", Terminal],
              ["telemetry", "Telemetry", Activity],
              ["volumes", `Volumes${counts.all ? ` (${counts.all})` : ""}`, FolderArchive],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition ${
                tab === id
                  ? "bg-white/[0.09] text-zinc-100"
                  : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-300"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
              {id === "volumes" && counts.failed > 0 && (
                <span className="rounded-full bg-rose-500/20 px-1.5 text-[9px] text-rose-300">
                  {counts.failed}
                </span>
              )}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 text-zinc-500 transition hover:bg-white/[0.06] hover:text-zinc-200"
          aria-label="Close sandbox inspector"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {!job ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.03] text-zinc-500">
            <Terminal className="h-5 w-5" />
          </div>
          <p className="text-xs font-medium text-zinc-300">No active sandbox selected</p>
          <p className="mt-1 max-w-[220px] text-[11px] leading-relaxed text-zinc-500">
            Launch a download task or pick a past run from the sidebar to inspect live logs, runtime cycles, and per-volume checkpoints.
          </p>
        </div>
      ) : (
        <>
          {/* TERMINAL TAB */}
          {tab === "terminal" && (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center gap-1.5 border-b border-white/[0.06] px-3 py-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2 top-1.5 h-3 w-3 text-zinc-500" />
                  <input
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    placeholder="Filter logs…"
                    className="w-full rounded-md border border-white/[0.08] bg-[#09090b] py-1 pl-6 pr-2 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setAutoScroll((v) => !v)}
                  className={`rounded-md border px-2 py-1 text-[10px] font-medium transition ${
                    autoScroll
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                      : "border-white/10 text-zinc-500 hover:text-zinc-300"
                  }`}
                >
                  Tail
                </button>
                <button
                  type="button"
                  onClick={copyLogs}
                  className="rounded-md border border-white/10 p-1 text-zinc-400 hover:text-zinc-100"
                  title="Copy logs"
                  aria-label="Copy logs"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={downloadLogs}
                  className="rounded-md border border-white/10 p-1 text-zinc-400 hover:text-zinc-100"
                  title="Download .log"
                  aria-label="Download logs"
                >
                  <Download className="h-3.5 w-3.5" />
                </button>
              </div>
              <div
                ref={logRef}
                className="min-h-0 flex-1 overflow-auto bg-[#070709] p-3 font-mono text-[11px] leading-[1.6]"
                aria-label="Sandbox terminal log"
              >
                {logLines.map((line, i) => (
                  <div key={i} className={`whitespace-pre-wrap break-all ${classifyLogLine(line)}`}>
                    {line || "\u00A0"}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TELEMETRY TAB */}
          {tab === "telemetry" && (
            <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
              {/* Runtime Window & Auto Pause/Resume Card */}
              <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#121216] p-3.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                    <Clock className="h-3.5 w-3.5 text-emerald-400" />
                    Runtime Window (Cycle #{job.cycleCount})
                  </span>
                  {job.endlessMode && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                      <InfinityIcon className="h-3 w-3" /> Auto-rotate
                    </span>
                  )}
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    className={`h-full rounded-full transition-all ${
                      cyclePct > 85 ? "bg-amber-400" : "bg-emerald-500"
                    }`}
                    style={{ width: `${active ? Math.max(3, cyclePct) : 0}%` }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-lg bg-[#09090b] p-2">
                    <p className="text-[10px] text-zinc-500">Current cycle</p>
                    <p className="font-mono text-zinc-200">
                      {active ? formatDuration(cycleElapsedSec) : job.status === "paused" ? "Paused" : "Ended"}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#09090b] p-2">
                    <p className="text-[10px] text-zinc-500">
                      {job.endlessMode ? "Next pause/resume" : "Window ceiling"}
                    </p>
                    <p className="font-mono text-zinc-200">
                      {active
                        ? formatDuration(Math.max(0, rotateAtMin * 60 - cycleElapsedSec))
                        : `${job.windowMinutes}m`}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#09090b] p-2">
                    <p className="text-[10px] text-zinc-500">Total active compute</p>
                    <p className="font-mono text-zinc-200">
                      {formatDuration(job.totalRuntimeSec + cycleElapsedSec)}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#09090b] p-2">
                    <p className="text-[10px] text-zinc-500">Throughput</p>
                    <p className="font-mono text-zinc-200">
                      {active && p?.speedBytesPerSec ? formatSpeed(p.speedBytesPerSec) : "—"}
                    </p>
                  </div>
                </div>
              </div>

              {/* Resource Gauges */}
              <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#121216] p-3.5">
                <p className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                  <HardDrive className="h-3.5 w-3.5 text-zinc-400" />
                  Sandbox Resources
                </p>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-zinc-400">Disk usage</span>
                    <span className="font-mono text-zinc-200">
                      {p?.diskTotalBytes
                        ? `${formatBytes(p.diskUsedBytes)} / ${formatBytes(p.diskTotalBytes)} (${formatBytes(p.diskFreeBytes)} free)`
                        : "Waiting for sample…"}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                    <div
                      className={`h-full rounded-full ${
                        (diskPct ?? 0) > 85 ? "bg-rose-400" : (diskPct ?? 0) > 70 ? "bg-amber-400" : "bg-emerald-500"
                      }`}
                      style={{ width: `${diskPct ?? 0}%` }}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-zinc-400">Memory</span>
                    <span className="font-mono text-zinc-200">
                      {p?.memTotalBytes ? `${formatBytes(p.memUsedBytes)} / ${formatBytes(p.memTotalBytes)}` : "—"}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                    <div className="h-full rounded-full bg-sky-400" style={{ width: `${memPct ?? 0}%` }} />
                  </div>
                </div>

                <div className="flex justify-between text-[11px]">
                  <span className="text-zinc-400">CPU</span>
                  <span className="font-mono text-zinc-200">
                    {p?.cpuUsedPct !== null && p?.cpuUsedPct !== undefined ? `${p.cpuUsedPct}%` : "—"}
                  </span>
                </div>

                <div className="border-t border-white/[0.06] pt-2 text-[10px] font-mono text-zinc-500">
                  <p className="truncate">ID: {job.sandboxId ?? "pending"}</p>
                  {job.manifest?.workDir && <p className="truncate">Workdir: {job.manifest.workDir}</p>}
                  {job.manifest?.volumeName && <p className="truncate">Volume: {job.manifest.volumeName}</p>}
                </div>
              </div>

              {/* Cycle Rotation History */}
              <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-[#121216] p-3.5">
                <p className="text-xs font-medium text-zinc-200">Pause / Resume Cycle Log</p>
                {p?.cycleEvents && p.cycleEvents.length > 0 ? (
                  <ol className="space-y-2">
                    {[...p.cycleEvents].reverse().map((ev, i) => (
                      <li key={i} className="border-l border-white/10 pl-2.5 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] font-medium uppercase text-emerald-300">
                            C{ev.cycle} · {ev.event.replace("_", " ")}
                          </span>
                          <span className="font-mono text-[10px] text-zinc-600">
                            {new Date(ev.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                          </span>
                        </div>
                        <p className="mt-0.5 text-zinc-400">{ev.note}</p>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-[11px] text-zinc-500">No cycle events recorded yet.</p>
                )}
              </div>
            </div>
          )}

          {/* VOLUMES TAB */}
          {tab === "volumes" && (
            <div className="flex min-h-0 flex-1 flex-col">
              {volumeRows.length === 0 ? (
                <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-zinc-500">
                  {job.sourceType === "rar"
                    ? "Manifest is loading…"
                    : "Volume matrix applies to multi-part archive (.rar/.7z) jobs."}
                </div>
              ) : (
                <>
                  <div className="space-y-2 border-b border-white/[0.06] p-3">
                    <div className="flex flex-wrap gap-1">
                      {(
                        [
                          ["all", `All ${counts.all}`],
                          ["done", `Done ${counts.done}`],
                          ["relayed", `Relayed ${counts.relayed}`],
                          ["downloading", `Active ${counts.downloading}`],
                          ["failed", `Failed ${counts.failed}`],
                          ["queued", `Queued ${counts.queued}`],
                        ] as const
                      )
                        .filter(([k]) => k === "all" || counts[k] > 0)
                        .map(([k, lbl]) => (
                          <button
                            key={k}
                            type="button"
                            onClick={() => setVolFilter(k)}
                            className={`rounded-md px-2 py-0.5 font-mono text-[10px] transition ${
                              volFilter === k
                                ? "bg-white/15 text-zinc-100"
                                : "bg-white/[0.03] text-zinc-500 hover:text-zinc-300"
                            }`}
                          >
                            {lbl}
                          </button>
                        ))}
                    </div>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-1.5 h-3.5 w-3.5 text-zinc-500" />
                      <input
                        value={volQuery}
                        onChange={(e) => setVolQuery(e.target.value)}
                        placeholder="Search volumes…"
                        className="w-full rounded-md border border-white/[0.08] bg-[#09090b] py-1 pl-8 pr-2 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none"
                      />
                    </div>
                    {counts.failed > 0 && (job.status === "paused" || job.status === "failed") && (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => onRetryWithOverrides(urlOverrides)}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
                      >
                        <Play className="h-3 w-3 fill-current" />
                        Retry {counts.failed} failed part{counts.failed === 1 ? "" : "s"}
                        {Object.values(urlOverrides).some((v) => v.trim()) ? " (with patched URLs)" : ""}
                      </button>
                    )}
                  </div>

                  <ul className="min-h-0 flex-1 divide-y divide-white/[0.04] overflow-auto">
                    {visibleVolumes.slice(0, 300).map((v) => (
                      <li key={v.id} className="space-y-1.5 px-3 py-2 text-[11px]">
                        <div className="flex items-center gap-2">
                          {v.state === "done" && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                          {v.state === "relayed" && <CloudUpload className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                          {v.state === "downloading" && (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
                          )}
                          {v.state === "failed" && <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />}
                          {v.state === "queued" && (
                            <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-zinc-600" />
                          )}
                          <span className="truncate font-mono text-zinc-200" title={v.name}>
                            {v.name}
                          </span>
                          <span className="ml-auto shrink-0 font-mono text-[10px] text-zinc-600">
                            {v.id}
                          </span>
                        </div>
                        {v.state === "failed" && (
                          <div className="space-y-1 pl-5">
                            <p className="text-[10px] text-rose-300/90">{v.reason}</p>
                            <input
                              value={urlOverrides[v.id] ?? ""}
                              onChange={(e) =>
                                setUrlOverrides((m) => ({ ...m, [v.id]: e.target.value }))
                              }
                              placeholder="Optional: paste fresh mirror URL…"
                              className="w-full rounded border border-rose-500/30 bg-[#09090b] px-2 py-1 font-mono text-[10px] text-zinc-200 placeholder:text-zinc-600 focus:border-emerald-500/50 focus:outline-none"
                            />
                          </div>
                        )}
                      </li>
                    ))}
                    {visibleVolumes.length > 300 && (
                      <li className="px-3 py-3 text-center text-[11px] text-zinc-500">
                        Showing first 300 of {visibleVolumes.length} volumes — use search to filter.
                      </li>
                    )}
                  </ul>
                </>
              )}
            </div>
          )}
        </>
      )}
    </aside>
  );
}
