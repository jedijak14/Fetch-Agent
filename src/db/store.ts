import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { desc, eq, isNull, sql } from "drizzle-orm";
import { ensurePgSchema, getDb, hasDatabaseUrl } from "./index";
import { jobs, type Job, type NewJob } from "./schema";
import {
  parseJsonSafe,
  type ClientJob,
  type HistoryItem,
  type JobFallbackSnapshot,
  type JobManifestMeta,
  type JobProgress,
} from "@/lib/client-types";

const MAX_LOG_CHARS = 300_000;

type SerializedLocalJob = {
  id: string;
  userId?: string | null;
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
  endlessMode: boolean;
  windowMinutes: number;
  cycleCount: number;
  cycleStartedAt: string | null;
  totalRuntimeSec: number;
  pausedAt: string | null;
  deliveryMode: string;
  manifestJson: string | null;
  progressJson: string | null;
  createdAt: string;
  updatedAt: string;
};

type LocalStoreState = {
  jobs: Record<string, SerializedLocalJob>;
};

const g = globalThis as typeof globalThis & {
  __fetchAgentLocalCache?: LocalStoreState;
  __fetchAgentLocalLock?: Promise<void>;
  __fetchAgentLocalPath?: string;
};

function resolveLocalFile(): string {
  if (g.__fetchAgentLocalPath) return g.__fetchAgentLocalPath;
  const preferred = process.env.FETCH_AGENT_DATA_DIR
    ? path.join(process.env.FETCH_AGENT_DATA_DIR, "jobs.json")
    : path.join(process.cwd(), ".data", "jobs.json");
  g.__fetchAgentLocalPath = preferred;
  return preferred;
}

async function withLocalLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = g.__fetchAgentLocalLock ?? Promise.resolve();
  let release!: () => void;
  g.__fetchAgentLocalLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function loadLocal(): Promise<LocalStoreState> {
  if (g.__fetchAgentLocalCache) return g.__fetchAgentLocalCache;
  const file = resolveLocalFile();
  try {
    const raw = await readFile(file, "utf-8");
    const parsed = JSON.parse(raw) as LocalStoreState;
    if (parsed && typeof parsed.jobs === "object") {
      g.__fetchAgentLocalCache = parsed;
      return parsed;
    }
  } catch {
    /* fresh store */
  }
  const empty: LocalStoreState = { jobs: {} };
  g.__fetchAgentLocalCache = empty;
  return empty;
}

async function saveLocal(state: LocalStoreState): Promise<void> {
  let file = resolveLocalFile();
  const payload = JSON.stringify(state);
  try {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, payload, "utf-8");
    await rename(tmp, file);
  } catch {
    // Fall back to /tmp on read-only serverless filesystems
    file = "/tmp/fetch-agent-jobs.json";
    g.__fetchAgentLocalPath = file;
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, payload, "utf-8");
    await rename(tmp, file);
  }
}

function toJobRecord(s: SerializedLocalJob): Job {
  return {
    ...s,
    userId: s.userId ?? null,
    expiresAt: s.expiresAt ? new Date(s.expiresAt) : null,
    cycleStartedAt: s.cycleStartedAt ? new Date(s.cycleStartedAt) : null,
    pausedAt: s.pausedAt ? new Date(s.pausedAt) : null,
    createdAt: new Date(s.createdAt),
    updatedAt: new Date(s.updatedAt),
  };
}

export function serializeClientJob(job: Job, serverTracked?: boolean): ClientJob {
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
    logs: job.logs,
    error: job.error,
    deliveredTo: job.deliveredTo,
    expiresAt: job.expiresAt ? job.expiresAt.toISOString() : null,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    endlessMode: job.endlessMode,
    windowMinutes: job.windowMinutes,
    cycleCount: job.cycleCount,
    cycleStartedAt: job.cycleStartedAt ? job.cycleStartedAt.toISOString() : null,
    totalRuntimeSec: job.totalRuntimeSec,
    pausedAt: job.pausedAt ? job.pausedAt.toISOString() : null,
    deliveryMode: job.deliveryMode,
    manifest: parseJsonSafe<JobManifestMeta>(job.manifestJson),
    progress: parseJsonSafe<JobProgress>(job.progressJson),
    serverTracked,
  };
}

export function serializeHistoryItem(job: Job): HistoryItem {
  const manifest = parseJsonSafe<JobManifestMeta>(job.manifestJson);
  const progress = parseJsonSafe<JobProgress>(job.progressJson);
  return {
    id: job.id,
    status: job.status,
    sourceType: job.sourceType,
    sourceLabel: job.sourceLabel,
    resultName: job.resultName,
    resultSize: job.resultSize,
    cycleCount: job.cycleCount,
    endlessMode: job.endlessMode,
    deliveryMode: job.deliveryMode,
    totalVolumes: progress?.totalVolumes ?? manifest?.entries.length ?? (job.sourceType === "rar" ? 0 : 1),
    completedVolumes: progress?.completedVolumes ?? 0,
    relayedVolumes: progress?.relayedVolumes ?? 0,
    failedVolumes: progress?.failedVolumes ?? 0,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

export function getStorageBackend(): "postgres" | "local" {
  return hasDatabaseUrl() ? "postgres" : "local";
}

export async function checkStorageHealth(): Promise<{ ok: boolean; backend: "postgres" | "local" }> {
  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    await getDb().execute(sql`select 1`);
    return { ok: true, backend: "postgres" };
  }
  await loadLocal();
  return { ok: true, backend: "local" };
}

export async function listJobs(limit = 30, userId?: string | null): Promise<Job[]> {
  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const db = getDb();
    if (userId) {
      return db
        .select()
        .from(jobs)
        .where(eq(jobs.userId, userId))
        .orderBy(desc(jobs.createdAt))
        .limit(limit);
    }
    return db
      .select()
      .from(jobs)
      .where(isNull(jobs.userId))
      .orderBy(desc(jobs.createdAt))
      .limit(limit);
  }
  return withLocalLock(async () => {
    const state = await loadLocal();
    return Object.values(state.jobs)
      .map(toJobRecord)
      .filter((j) => (userId ? j.userId === userId : !j.userId))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  });
}

export async function getJob(id: string): Promise<Job | null> {
  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const [row] = await getDb().select().from(jobs).where(eq(jobs.id, id)).limit(1);
    return row ?? null;
  }
  return withLocalLock(async () => {
    const state = await loadLocal();
    const item = state.jobs[id];
    return item ? toJobRecord(item) : null;
  });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeDate(raw: string | null | undefined): Date | null {
  if (!raw || typeof raw !== "string") return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Fetches a job by ID, or — when running without Postgres on stateless serverless instances
 * (like Vercel Hobby) — rehydrates the non-secret job snapshot provided by the browser so
 * sandbox polling, pause, resume, upload, and download keep working across Lambda instances.
 */
export async function getOrRehydrateJob(
  id: string,
  fallback?: Partial<JobFallbackSnapshot> | null,
  userId?: string | null,
): Promise<Job | null> {
  const existing = await getJob(id);
  if (existing) {
    // If existing row lacks sandboxId (e.g. stale cold file) but fallback has one, backfill safely
    if (!existing.sandboxId && fallback?.sandboxId && typeof fallback.sandboxId === "string") {
      await patchJobRecord(id, {
        sandboxId: fallback.sandboxId.trim().slice(0, 120),
        status: existing.status === "queued" && typeof fallback.status === "string" ? fallback.status : existing.status,
      });
      return (await getJob(id)) ?? existing;
    }
    return existing;
  }
  if (!UUID_RE.test(id) || !fallback || typeof fallback !== "object") return null;
  const sourceType =
    fallback.sourceType === "magnet" || fallback.sourceType === "torrent" ? fallback.sourceType : "rar";
  const sandboxId =
    typeof fallback.sandboxId === "string" && fallback.sandboxId.trim()
      ? fallback.sandboxId.trim().slice(0, 120)
      : null;
  if (!sandboxId && !fallback.manifest) return null;

  const allowedStatuses = new Set([
    "queued",
    "running",
    "cycling",
    "paused",
    "uploading",
    "ready",
    "delivered",
    "failed",
    "cancelled",
    "closed",
  ]);
  const status =
    typeof fallback.status === "string" && allowedStatuses.has(fallback.status)
      ? fallback.status
      : "running";

  const created = await createJob({
    id,
    userId: userId ?? null,
    status,
    sourceType,
    sourceLabel:
      typeof fallback.sourceLabel === "string" && fallback.sourceLabel.trim()
        ? fallback.sourceLabel.trim().slice(0, 200)
        : "Reconnected sandbox",
    pageUrl: typeof fallback.pageUrl === "string" ? fallback.pageUrl.slice(0, 2000) : null,
    client: typeof fallback.client === "string" ? fallback.client.slice(0, 32) : null,
    sandboxId,
    resultPath: typeof fallback.resultPath === "string" ? fallback.resultPath.slice(0, 512) : null,
    resultName: typeof fallback.resultName === "string" ? fallback.resultName.slice(0, 256) : null,
    resultSize:
      typeof fallback.resultSize === "number" && Number.isFinite(fallback.resultSize)
        ? fallback.resultSize
        : null,
    deliveredTo: typeof fallback.deliveredTo === "string" ? fallback.deliveredTo.slice(0, 256) : null,
    expiresAt: safeDate(fallback.expiresAt),
    endlessMode: fallback.endlessMode !== false,
    windowMinutes: Math.min(Math.max(Math.round(Number(fallback.windowMinutes) || 58), 5), 1440),
    cycleCount: Math.max(1, Math.round(Number(fallback.cycleCount) || 1)),
    cycleStartedAt: safeDate(fallback.cycleStartedAt),
    totalRuntimeSec: Math.max(0, Math.round(Number(fallback.totalRuntimeSec) || 0)),
    pausedAt: safeDate(fallback.pausedAt),
    deliveryMode: fallback.deliveryMode === "relay" ? "relay" : "sandbox",
    manifestJson: fallback.manifest ? JSON.stringify(fallback.manifest) : null,
    progressJson: fallback.progress ? JSON.stringify(fallback.progress) : null,
    logs: sandboxId ? `Reconnected to E2B sandbox ${sandboxId}...\n` : "",
  });
  return created;
}

export async function createJob(values: NewJob): Promise<Job> {
  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const [row] = await getDb().insert(jobs).values(values).returning();
    return row;
  }
  return withLocalLock(async () => {
    const state = await loadLocal();
    const now = new Date().toISOString();
    const id = values.id ?? randomUUID();
    const record: SerializedLocalJob = {
      id,
      userId: values.userId ?? null,
      status: values.status ?? "queued",
      sourceType: values.sourceType,
      sourceLabel: values.sourceLabel,
      pageUrl: values.pageUrl ?? null,
      client: values.client ?? null,
      sandboxId: values.sandboxId ?? null,
      resultPath: values.resultPath ?? null,
      resultName: values.resultName ?? null,
      resultSize: values.resultSize ?? null,
      logs: values.logs ?? "",
      error: values.error ?? null,
      deliveredTo: values.deliveredTo ?? null,
      expiresAt: values.expiresAt ? values.expiresAt.toISOString() : null,
      endlessMode: values.endlessMode ?? true,
      windowMinutes: values.windowMinutes ?? 58,
      cycleCount: values.cycleCount ?? 1,
      cycleStartedAt: values.cycleStartedAt ? values.cycleStartedAt.toISOString() : null,
      totalRuntimeSec: values.totalRuntimeSec ?? 0,
      pausedAt: values.pausedAt ? values.pausedAt.toISOString() : null,
      deliveryMode: values.deliveryMode ?? "sandbox",
      manifestJson: values.manifestJson ?? null,
      progressJson: values.progressJson ?? null,
      createdAt: now,
      updatedAt: now,
    };
    state.jobs[id] = record;
    // Keep local store tidy (most recent 80 jobs)
    const keys = Object.keys(state.jobs);
    if (keys.length > 80) {
      keys
        .sort((a, b) => state.jobs[a].createdAt.localeCompare(state.jobs[b].createdAt))
        .slice(0, keys.length - 80)
        .forEach((k) => delete state.jobs[k]);
    }
    await saveLocal(state);
    return toJobRecord(record);
  });
}

export async function patchJobRecord(id: string, values: Partial<NewJob>): Promise<void> {
  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    await getDb()
      .update(jobs)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(jobs.id, id));
    return;
  }
  await withLocalLock(async () => {
    const state = await loadLocal();
    const existing = state.jobs[id];
    if (!existing) return;
    if (values.userId !== undefined) existing.userId = values.userId ?? null;
    if (values.status !== undefined) existing.status = values.status;
    if (values.sourceType !== undefined) existing.sourceType = values.sourceType;
    if (values.sourceLabel !== undefined) existing.sourceLabel = values.sourceLabel;
    if (values.pageUrl !== undefined) existing.pageUrl = values.pageUrl ?? null;
    if (values.client !== undefined) existing.client = values.client ?? null;
    if (values.sandboxId !== undefined) existing.sandboxId = values.sandboxId ?? null;
    if (values.resultPath !== undefined) existing.resultPath = values.resultPath ?? null;
    if (values.resultName !== undefined) existing.resultName = values.resultName ?? null;
    if (values.resultSize !== undefined) existing.resultSize = values.resultSize ?? null;
    if (values.logs !== undefined) existing.logs = values.logs.slice(-MAX_LOG_CHARS);
    if (values.error !== undefined) existing.error = values.error ?? null;
    if (values.deliveredTo !== undefined) existing.deliveredTo = values.deliveredTo ?? null;
    if (values.expiresAt !== undefined) {
      existing.expiresAt = values.expiresAt ? values.expiresAt.toISOString() : null;
    }
    if (values.endlessMode !== undefined) existing.endlessMode = values.endlessMode;
    if (values.windowMinutes !== undefined) existing.windowMinutes = values.windowMinutes;
    if (values.cycleCount !== undefined) existing.cycleCount = values.cycleCount;
    if (values.cycleStartedAt !== undefined) {
      existing.cycleStartedAt = values.cycleStartedAt ? values.cycleStartedAt.toISOString() : null;
    }
    if (values.totalRuntimeSec !== undefined) existing.totalRuntimeSec = values.totalRuntimeSec;
    if (values.pausedAt !== undefined) {
      existing.pausedAt = values.pausedAt ? values.pausedAt.toISOString() : null;
    }
    if (values.deliveryMode !== undefined) existing.deliveryMode = values.deliveryMode;
    if (values.manifestJson !== undefined) existing.manifestJson = values.manifestJson ?? null;
    if (values.progressJson !== undefined) existing.progressJson = values.progressJson ?? null;
    existing.updatedAt = new Date().toISOString();
    await saveLocal(state);
  });
}

export async function appendJobLogs(id: string, lines: string[]): Promise<void> {
  if (lines.length === 0) return;
  const text = lines.join("\n") + "\n";
  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    await getDb()
      .update(jobs)
      .set({
        logs: sql`right(${jobs.logs} || ${text}, ${MAX_LOG_CHARS})`,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, id));
    return;
  }
  await withLocalLock(async () => {
    const state = await loadLocal();
    const existing = state.jobs[id];
    if (!existing) return;
    const next = existing.logs + text;
    existing.logs = next.length > MAX_LOG_CHARS ? next.slice(next.length - MAX_LOG_CHARS) : next;
    existing.updatedAt = new Date().toISOString();
    await saveLocal(state);
  });
}

export async function deleteJobRecord(id: string): Promise<boolean> {
  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    const rows = await getDb().delete(jobs).where(eq(jobs.id, id)).returning({ id: jobs.id });
    return rows.length > 0;
  }
  return withLocalLock(async () => {
    const state = await loadLocal();
    if (!state.jobs[id]) return false;
    delete state.jobs[id];
    await saveLocal(state);
    return true;
  });
}

export async function deleteJobsByUser(userId: string): Promise<void> {
  if (hasDatabaseUrl()) {
    await ensurePgSchema();
    await getDb().delete(jobs).where(eq(jobs.userId, userId));
    return;
  }
  await withLocalLock(async () => {
    const state = await loadLocal();
    let changed = false;
    for (const [jid, j] of Object.entries(state.jobs)) {
      if (j.userId === userId) {
        delete state.jobs[jid];
        changed = true;
      }
    }
    if (changed) await saveLocal(state);
  });
}
