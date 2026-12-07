import type { GDriveDestination } from "./gdrive";
import type { ManifestEntry } from "./rar-utils";

export type { GDriveDestination };

export type SourceType = "rar" | "magnet" | "torrent";
export type DeliveryMode = "sandbox" | "relay";
export type BundleMode = "auto" | "compressed" | "folder";
export type TorrentClient = "qbittorrent" | "aria2";

export type JobStatus =
  | "queued"
  | "running"
  | "cycling"
  | "paused"
  | "uploading"
  | "ready"
  | "delivered"
  | "failed"
  | "cancelled"
  | "closed";

export type VolumeStateCode =
  | "queued"
  | "downloading"
  | "done"
  | "relayed"
  | "failed";

export type FailedVolumeDetail = {
  id: string;
  name: string;
  url: string;
  reason: string;
  attempts: number;
};

export type CycleEvent = {
  cycle: number;
  at: string;
  event: "started" | "paused" | "resumed" | "rebooted" | "handoff" | "manual_pause" | "manual_resume";
  note: string;
  sandboxId?: string;
};

export type JobProgress = {
  phase:
    | "boot"
    | "tools"
    | "download"
    | "relay"
    | "extract"
    | "bundle"
    | "upload"
    | "done"
    | "paused"
    | "failed";
  totalVolumes: number;
  completedVolumes: number;
  relayedVolumes: number;
  failedVolumes: number;
  downloadedBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  activeFiles: string[];
  diskUsedBytes: number | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  cpuUsedPct: number | null;
  memUsedBytes: number | null;
  memTotalBytes: number | null;
  torrentPct: number | null;
  torrentState: string | null;
  torrentSeeds: number | null;
  doneIds: string[];
  relayedIds: string[];
  failedDetails: FailedVolumeDetail[];
  isFolderResult: boolean;
  resultFileCount: number | null;
  cycleEvents: CycleEvent[];
  updatedAt: string;
};

/** Safe non-secret job manifest persisted in DB for resume, retry, & sandbox handoff. */
export type JobManifestMeta = {
  entries: ManifestEntry[];
  sourceUrl?: string; // magnet or .torrent
  concurrency: number;
  bundleMode: BundleMode;
  deliveryMode: DeliveryMode;
  endlessMode: boolean;
  windowMinutes: number;
  rotateAtMinutes: number;
  relayWatermarkMb: number;
  relayExtractSingle: boolean;
  relayDestLabel: string | null;
  volumeName: string | null;
  workDir: string | null;
  hasPassword: boolean;
  hasCustomHeaders: boolean;
};

export type ClientJob = {
  id: string;
  status: string;
  sourceType: string;
  sourceLabel: string;
  pageUrl: string | null;
  client: string | null;
  sandboxId: string | null;
  resultPath: string | null;
  resultName: string | null;
  resultSize: number | null;
  logs: string;
  error: string | null;
  deliveredTo: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  endlessMode: boolean;
  windowMinutes: number;
  cycleCount: number;
  cycleStartedAt: string | null;
  totalRuntimeSec: number;
  pausedAt: string | null;
  deliveryMode: string;
  manifest: JobManifestMeta | null;
  progress: JobProgress | null;
  serverTracked?: boolean;
};

export type HistoryItem = {
  id: string;
  status: string;
  sourceType: string;
  sourceLabel: string;
  resultName: string | null;
  resultSize: number | null;
  cycleCount: number;
  endlessMode: boolean;
  deliveryMode: string;
  totalVolumes: number;
  completedVolumes: number;
  relayedVolumes: number;
  failedVolumes: number;
  createdAt: string;
  updatedAt: string;
};

export type CloudDestination =
  | { mode: "put"; url: string; headers: string }
  | {
      mode: "s3";
      endpoint: string;
      region: string;
      bucket: string;
      key: string;
      accessKeyId: string;
      secretAccessKey: string;
      sessionToken: string;
    }
  | GDriveDestination
  | { mode: "rclone"; config: string; dest: string };

/** Non-secret snapshot sent by the browser so stateless serverless endpoints can reconnect across cold Lambdas. */
export type JobFallbackSnapshot = {
  id: string;
  status: string;
  sourceType: string;
  sourceLabel: string;
  pageUrl: string | null;
  client: string | null;
  sandboxId: string | null;
  resultPath: string | null;
  resultName: string | null;
  resultSize: number | null;
  deliveredTo: string | null;
  expiresAt: string | null;
  createdAt: string;
  endlessMode: boolean;
  windowMinutes: number;
  cycleCount: number;
  cycleStartedAt: string | null;
  totalRuntimeSec: number;
  pausedAt: string | null;
  deliveryMode: string;
  manifest: JobManifestMeta | null;
  progress: JobProgress | null;
};

export function toFallbackSnapshot(job: ClientJob): JobFallbackSnapshot {
  return {
    id: job.id,
    status: job.status,
    sourceType: job.sourceType,
    sourceLabel: job.sourceLabel,
    pageUrl: job.pageUrl,
    client: job.client,
    sandboxId: job.sandboxId,
    resultPath: job.resultPath,
    resultName: job.resultName,
    resultSize: job.resultSize,
    deliveredTo: job.deliveredTo,
    expiresAt: job.expiresAt,
    createdAt: job.createdAt,
    endlessMode: job.endlessMode,
    windowMinutes: job.windowMinutes,
    cycleCount: job.cycleCount,
    cycleStartedAt: job.cycleStartedAt,
    totalRuntimeSec: job.totalRuntimeSec,
    pausedAt: job.pausedAt,
    deliveryMode: job.deliveryMode,
    manifest: job.manifest,
    progress: job.progress,
  };
}

export type AccountDefaults = {
  endlessMode: boolean;
  windowMinutes: number;
  concurrency: number;
};

export type ClientUser = {
  id: string;
  email: string;
  displayName: string;
  hasE2bApiKey: boolean;
  e2bApiKeyHint: string | null;
  hasGdriveToken: boolean;
  defaults: AccountDefaults;
  createdAt: string;
};

export type AuthStorageInfo = {
  backend: "postgres" | "local";
  serverlessEphemeral: boolean;
};

export type ChatSummary = {
  id: string;
  title: string;
  preview: string | null;
  activeJobId: string | null;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
};

export type ChatThread = ChatSummary & {
  messages: unknown[];
};

export const ACTIVE_STATUSES = ["queued", "running", "cycling", "uploading"];
export const TERMINAL_STATUSES = ["cancelled", "closed"];

export function createEmptyProgress(totalVolumes = 0): JobProgress {
  return {
    phase: "boot",
    totalVolumes,
    completedVolumes: 0,
    relayedVolumes: 0,
    failedVolumes: 0,
    downloadedBytes: 0,
    speedBytesPerSec: 0,
    etaSeconds: null,
    activeFiles: [],
    diskUsedBytes: null,
    diskFreeBytes: null,
    diskTotalBytes: null,
    cpuUsedPct: null,
    memUsedBytes: null,
    memTotalBytes: null,
    torrentPct: null,
    torrentState: null,
    torrentSeeds: null,
    doneIds: [],
    relayedIds: [],
    failedDetails: [],
    isFolderResult: false,
    resultFileCount: null,
    cycleEvents: [],
    updatedAt: new Date().toISOString(),
  };
}

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n) || n < 0) return "—";
  if (n === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatSpeed(bytesPerSec: number | null | undefined): string {
  if (!bytesPerSec || bytesPerSec <= 0) return "0 MB/s";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || seconds < 0 || !Number.isFinite(seconds)) return "—";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${String(rem).padStart(2, "0")}s`;
  return `${rem}s`;
}

export function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
