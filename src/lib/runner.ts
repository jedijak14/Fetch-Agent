import {
  CommandExitError,
  GuestUnresponsiveError,
  InvalidArgumentError,
  NotEnoughSpaceError,
  Sandbox,
  SandboxNotFoundError,
  SandboxNotRunningError,
} from "e2b";
import {
  appendJobLogs,
  getJob,
  patchJobRecord,
} from "@/db/store";
import {
  createEmptyProgress,
  parseJsonSafe,
  type BundleMode,
  type CloudDestination,
  type CycleEvent,
  type DeliveryMode,
  type JobManifestMeta,
  type JobProgress,
  type SourceType,
  type TorrentClient,
} from "./client-types";
import {
  buildGDriveRcloneConfig,
  normalizeGoogleDriveToken,
  parseGoogleDriveFolderInput,
} from "./gdrive";
import { PIPELINE_SCRIPT } from "./pipeline-script";
import {
  buildManifestEntries,
  safeName,
  serializeManifestTsv,
  type ManifestEntry,
} from "./rar-utils";
import { UPLOAD_SCRIPT } from "./upload-script";

export type { SourceType, CloudDestination as Destination };

export type JobInput = {
  type: SourceType;
  urls: string[];
  nameHints?: Record<string, string>;
  client: TorrentClient;
  password: string;
  customHeaders: string;
  gdriveToken?: string;
  pageUrl: string;
  label: string;
  endlessMode: boolean;
  windowMinutes: number;
  rotateAtMinutes?: number;
  concurrency: number;
  bundleMode: BundleMode;
  deliveryMode: DeliveryMode;
  relayWatermarkMb: number;
  relayExtractSingle: boolean;
  relayDest?: CloudDestination | null;
  volumeName: string;
};

export type ResumeOptions = {
  password?: string;
  customHeaders?: string;
  gdriveToken?: string;
  urlOverrides?: Record<string, string>;
  relayDest?: CloudDestination | null;
  retryFailedOnly?: boolean;
};

type RegistryEntry = {
  cancelled: boolean;
  pausing: boolean;
  sandbox?: Sandbox;
  logOffset: number;
  lastCycleAt: number;
  totalRuntimeSec: number;
  cycleCount: number;
  workDir: string;
  runtimeEnvs: Record<string, string>;
  relayRcloneConf?: string;
  relaySaJson?: string;
};

const g = globalThis as typeof globalThis & { __jobRegistry?: Map<string, RegistryEntry> };
const registry = (g.__jobRegistry ??= new Map<string, RegistryEntry>());

export function isJobTrackedLocally(id: string): boolean {
  return registry.has(id);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PAUSED_RETENTION_MS = 7 * 24 * 3600_000; // 7 days retention while paused ($0 compute)

export { safeName };

export function friendlyError(e: unknown): string {
  const name = e instanceof Error ? e.constructor.name : "";
  const msg = e instanceof Error ? e.message : String(e);
  if (name === "AuthenticationError" || /401|invalid api key|unauthor/i.test(msg)) {
    return "E2B rejected that API key. Copy a fresh key from your E2B dashboard.";
  }
  if (name === "RateLimitError" || /429/.test(msg)) {
    return "E2B rate limit or concurrent sandbox quota reached. Pause/close idle sandboxes or wait briefly.";
  }
  if (e instanceof NotEnoughSpaceError || /no space left|enospc|disk full/i.test(msg)) {
    return "Sandbox ran out of disk space. Use Cloud Relay mode (S3/R2/rclone) or mount a persistent E2B Volume for huge archives.";
  }
  if (e instanceof SandboxNotFoundError || /sandbox.*not found/i.test(msg)) {
    return "The sandbox no longer exists (it was destroyed or expired). Use Handoff to continue remaining volumes in a fresh sandbox.";
  }
  if (e instanceof SandboxNotRunningError || /not running/i.test(msg)) {
    return "The sandbox paused or stopped running. Click Resume to wake its snapshot and continue.";
  }
  return msg;
}

export function describeDestination(dest: CloudDestination): string {
  if (dest.mode === "put") {
    try {
      return `HTTP PUT ${new URL(dest.url).host}`;
    } catch {
      return "HTTP PUT";
    }
  }
  if (dest.mode === "gdrive") {
    const f = parseGoogleDriveFolderInput(dest.folder);
    return `Google Drive (${f.label})`;
  }
  if (dest.mode === "s3") {
    const key = dest.key.trim().replace(/^\/+|\/+$/g, "");
    return key ? `s3://${dest.bucket}/${key}` : `s3://${dest.bucket}`;
  }
  return `rclone ${dest.dest}`;
}

function buildRelayConfig(
  dest: CloudDestination | null | undefined,
  fallbackPrefix: string,
  workDir: string,
): { envs: Record<string, string>; rcloneConf?: string; saJson?: string; label: string | null } {
  if (!dest) return { envs: {}, label: null };
  if (dest.mode === "gdrive") {
    const gd = buildGDriveRcloneConfig(dest, `${workDir}/secrets/gdrive-sa.json`, fallbackPrefix, {
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    });
    return {
      envs: {
        RELAY_MODE: "gdrive",
        RELAY_TARGET: gd.target,
      },
      rcloneConf: gd.rcloneConf,
      saJson: gd.saJson,
      label: gd.label,
    };
  }
  if (dest.mode === "s3") {
    const prefix = (dest.key.trim() || fallbackPrefix).replace(/^\/+|\/+$/g, "");
    const envs: Record<string, string> = {
      RELAY_MODE: "s3",
      RELAY_TARGET: prefix ? `dest:${dest.bucket}/${prefix}` : `dest:${dest.bucket}`,
      RCLONE_CONFIG_DEST_TYPE: "s3",
      RCLONE_CONFIG_DEST_PROVIDER: dest.endpoint ? "Other" : "AWS",
      RCLONE_CONFIG_DEST_ACCESS_KEY_ID: dest.accessKeyId,
      RCLONE_CONFIG_DEST_SECRET_ACCESS_KEY: dest.secretAccessKey,
      RCLONE_CONFIG_DEST_ENV_AUTH: "false",
    };
    if (dest.region) envs.RCLONE_CONFIG_DEST_REGION = dest.region;
    if (dest.endpoint) envs.RCLONE_CONFIG_DEST_ENDPOINT = dest.endpoint;
    if (dest.sessionToken) envs.RCLONE_CONFIG_DEST_SESSION_TOKEN = dest.sessionToken;
    return {
      envs,
      label: prefix ? `s3://${dest.bucket}/${prefix}` : `s3://${dest.bucket}`,
    };
  }
  if (dest.mode === "rclone") {
    return {
      envs: {
        RELAY_MODE: "rclone",
        RELAY_TARGET: dest.dest.replace(/\/+$/, ""),
      },
      rcloneConf: dest.config,
      label: `rclone ${dest.dest}`,
    };
  }
  return { envs: {}, label: null };
}

function extractBareGDriveToken(raw: string | undefined, dest?: CloudDestination | null): string {
  const fromRaw = raw?.trim();
  if (fromRaw) {
    const parsed = normalizeGoogleDriveToken(fromRaw);
    if (parsed.ok && parsed.bareAccessToken) return parsed.bareAccessToken;
  }
  if (dest?.mode === "gdrive" && dest.authMode === "oauth" && dest.token.trim()) {
    const parsed = normalizeGoogleDriveToken(dest.token);
    if (parsed.ok && parsed.bareAccessToken) return parsed.bareAccessToken;
  }
  return "";
}

function computeWindowConfig(endlessMode: boolean, requestedMinutes: number, customRotate?: number) {
  // Hobby plan allows up to 60m continuous runtime; Pro allows up to 1440m (24h).
  const windowMinutes = Math.min(Math.max(Math.round(requestedMinutes || 58), 5), 1440);
  // Default proactive rotation: 5 minutes before window ceiling (or 88% on short test windows)
  const defaultRotate =
    windowMinutes <= 15
      ? Math.max(3, windowMinutes - 2)
      : windowMinutes <= 60
        ? Math.min(windowMinutes - 5, 53)
        : windowMinutes - 10;
  const rotateAtMinutes = endlessMode
    ? Math.min(Math.max(Math.round(customRotate || defaultRotate), 3), Math.max(3, windowMinutes - 2))
    : windowMinutes;
  return { windowMinutes, rotateAtMinutes, windowMs: windowMinutes * 60_000, rotateMs: rotateAtMinutes * 60_000 };
}

// ---------------------------------------------------------------- Sandbox shell helpers
async function sh(
  sandbox: Sandbox,
  cmd: string,
  opts: { envs?: Record<string, string>; timeoutMs?: number } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const r = await sandbox.commands.run(cmd, {
      timeoutMs: opts.timeoutMs ?? 60_000,
      envs: opts.envs,
    });
    return { code: r.exitCode, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
  } catch (e) {
    if (e instanceof CommandExitError) {
      return { code: e.exitCode, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? "") };
    }
    throw e;
  }
}

async function createPersistentSandbox(
  id: string,
  apiKey: string,
  requestedWindowMs: number,
  endlessMode: boolean,
  volumeName: string,
  label: string,
): Promise<{ sandbox: Sandbox; persistenceEnabled: boolean; effectiveWindowMs: number }> {
  const volumeMounts = volumeName.trim()
    ? { "/mnt/fetch-vol": volumeName.trim() }
    : undefined;
  let effectiveWindowMs = requestedWindowMs;
  const makeOpts = (timeoutMs: number) => ({
    apiKey,
    timeoutMs,
    volumeMounts,
    metadata: {
      app: "fetch-agent",
      job: id,
      label: label.replace(/[\r\n\t]/g, " ").slice(0, 120),
    },
  });

  const attemptCreate = async (timeoutMs: number) => {
    const baseOpts = makeOpts(timeoutMs);
    if (!endlessMode) {
      const sandbox = await Sandbox.create(baseOpts);
      return { sandbox, persistenceEnabled: false, effectiveWindowMs: timeoutMs };
    }

    // Primary: native E2B auto-pause + auto-resume + 7-day paused retention ($0 compute while paused)
    try {
      const sandbox = await Sandbox.create({
        ...baseOpts,
        lifecycle: {
          onTimeout: "pause",
          autoResume: true,
          pausedRetentionMs: PAUSED_RETENTION_MS,
        },
      });
      return { sandbox, persistenceEnabled: true, effectiveWindowMs: timeoutMs };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/401|unauthor|invalid api key|429|rate limit|quota/i.test(msg)) throw e;
      if (/exceed|max.*timeout|3600/i.test(msg) && timeoutMs > 58 * 60_000) throw e;
      if (!(e instanceof InvalidArgumentError) && !/lifecycle|retention|pause|timeout/i.test(msg)) {
        throw e;
      }
    }

    // Secondary: lifecycle without explicit pausedRetentionMs
    try {
      const sandbox = await Sandbox.create({
        ...baseOpts,
        lifecycle: {
          onTimeout: "pause",
          autoResume: true,
        },
      });
      return { sandbox, persistenceEnabled: true, effectiveWindowMs: timeoutMs };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/401|unauthor|invalid api key|429|rate limit|quota/i.test(msg)) throw e;
      if (/exceed|max.*timeout|3600/i.test(msg) && timeoutMs > 58 * 60_000) throw e;
      // Fallback: standard sandbox; runner will still call sandbox.pause() proactively before 1h!
      const sandbox = await Sandbox.create(baseOpts);
      await appendJobLogs(id, [
        "NOTE: Created sandbox without lifecycle hook; proactive pause/resume cycling remains active.",
      ]);
      return { sandbox, persistenceEnabled: false, effectiveWindowMs: timeoutMs };
    }
  };

  try {
    return await attemptCreate(effectiveWindowMs);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // If user chose >60m on an E2B Hobby account, clamp gracefully to 58m instead of failing!
    if (effectiveWindowMs > 58 * 60_000 && /timeout|3600|hobby|exceed|maximum/i.test(msg)) {
      effectiveWindowMs = 58 * 60_000;
      await appendJobLogs(id, [
        "NOTE: E2B account limits single windows to 60m (Hobby plan). Automatically clamped to 58m with Endless Mode cycling.",
      ]);
      return await attemptCreate(effectiveWindowMs);
    }
    throw e;
  }
}

export async function connectResilient(
  sandboxId: string,
  apiKey: string,
  timeoutMs?: number,
): Promise<{ sandbox: Sandbox; rebooted: boolean }> {
  try {
    const sandbox = await Sandbox.connect(sandboxId, {
      apiKey,
      ...(timeoutMs ? { timeoutMs } : {}),
    });
    return { sandbox, rebooted: false };
  } catch (e) {
    if (e instanceof GuestUnresponsiveError || /unresponsive|reboot/i.test(String(e))) {
      const sandbox = await Sandbox.connect(sandboxId, {
        apiKey,
        onResume: "reboot",
        ...(timeoutMs ? { timeoutMs } : {}),
      });
      return { sandbox, rebooted: true };
    }
    throw e;
  }
}

async function pauseSandboxSafe(sandbox: Sandbox): Promise<"full" | "filesystem" | "already"> {
  try {
    const ok = await sandbox.pause({ mode: "full" });
    return ok ? "full" : "already";
  } catch {
    const ok = await sandbox.pause({ mode: "filesystem" });
    return ok ? "filesystem" : "already";
  }
}

async function recordCycleEvent(id: string, evt: CycleEvent, mergeProgress?: Partial<JobProgress>) {
  const row = await getJob(id);
  const current = parseJsonSafe<JobProgress>(row?.progressJson) ?? createEmptyProgress();
  const events = [...(current.cycleEvents ?? []), evt].slice(-40);
  const next: JobProgress = {
    ...current,
    ...mergeProgress,
    cycleEvents: events,
    updatedAt: new Date().toISOString(),
  };
  await patchJobRecord(id, { progressJson: JSON.stringify(next) });
}

async function readTelemetry(
  sandbox: Sandbox,
  workDir: string,
  existing: JobProgress | null,
): Promise<JobProgress | null> {
  let base = existing ?? createEmptyProgress();
  try {
    const pr = await sh(sandbox, `cat "${workDir}/state/progress.json" 2>/dev/null || true`, {
      timeoutMs: 15_000,
    });
    const raw = pr.stdout.trim();
    if (raw.startsWith("{")) {
      const parsed = JSON.parse(raw) as Partial<JobProgress>;
      base = {
        ...base,
        ...parsed,
        cycleEvents: existing?.cycleEvents ?? [],
        updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      };
    }
  } catch {
    /* ignore transient parse error */
  }

  try {
    const metrics = await sandbox.getMetrics();
    const latest = metrics[metrics.length - 1];
    if (latest) {
      base.cpuUsedPct = Math.round(latest.cpuUsedPct * 10) / 10;
      base.memUsedBytes = latest.memUsed;
      base.memTotalBytes = latest.memTotal;
      if (base.diskTotalBytes === null && latest.diskTotal > 0) {
        base.diskTotalBytes = latest.diskTotal;
        base.diskUsedBytes = latest.diskUsed;
        base.diskFreeBytes = Math.max(0, latest.diskTotal - latest.diskUsed);
      }
    }
  } catch {
    /* metrics optional */
  }
  return base;
}

function aliveCheckCmd(pidFile: string, procPattern: string): string {
  return `(p=$(cat "${pidFile}" 2>/dev/null || true); if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then echo alive; elif pgrep -f "${procPattern}" >/dev/null 2>&1; then echo alive; else echo dead; fi)`;
}

async function launchPipelineScript(
  sandbox: Sandbox,
  home: string,
  workDir: string,
  envs: Record<string, string>,
  resume: boolean,
  relayRcloneConf?: string,
  relaySaJson?: string,
) {
  if (relaySaJson) {
    await sh(sandbox, `mkdir -p "${workDir}/secrets"`);
    await sandbox.files.write(`${workDir}/secrets/gdrive-sa.json`, relaySaJson);
    await sh(sandbox, `chmod 600 "${workDir}/secrets/gdrive-sa.json"`);
  }
  if (relayRcloneConf) {
    await sh(sandbox, `mkdir -p "${home}/.config/rclone"`);
    await sandbox.files.write(`${home}/.config/rclone/rclone.conf`, relayRcloneConf);
    await sh(sandbox, `chmod 600 "${home}/.config/rclone/rclone.conf"`);
  }
  await sandbox.files.write(`${home}/run.sh`, PIPELINE_SCRIPT);
  const fullEnvs = {
    ...envs,
    WORK_DIR: workDir,
    RESUME: resume ? "1" : "0",
  };
  const redirect = resume ? ">>" : ">";
  await sh(
    sandbox,
    `rm -f "${workDir}/state/pause_requested"; mkdir -p "${workDir}/state"; setsid nohup bash "${home}/run.sh" ${redirect} "${home}/run.log" 2>&1 < /dev/null & disown 2>/dev/null || true`,
    { envs: fullEnvs },
  );
}

// ---------------------------------------------------------------- Cycle rotation (bypasses 1h continuous limit via official pause/resume)
async function rotateSandboxCycle(
  id: string,
  apiKey: string,
  sandbox: Sandbox,
  entry: RegistryEntry,
  home: string,
  windowMs: number,
  mode: "pipeline" | "upload",
  procPattern: string,
): Promise<Sandbox> {
  const now = Date.now();
  const elapsedSec = Math.max(0, Math.round((now - entry.lastCycleAt) / 1000));
  entry.totalRuntimeSec += elapsedSec;
  const oldCycle = entry.cycleCount;
  const sandboxId = sandbox.sandboxId;

  await patchJobRecord(id, {
    status: "cycling",
    totalRuntimeSec: entry.totalRuntimeSec,
  });
  await appendJobLogs(id, [
    "",
    `CYCLE: Cycle #${oldCycle} reached ${Math.round(elapsedSec / 60)}m — checkpointing & pausing sandbox ${sandboxId} to reset E2B continuous runtime clock...`,
  ]);

  if (mode === "pipeline") {
    // Gracefully signal worker to flush current partial downloads & torrent fastresume
    await sh(sandbox, `touch "${entry.workDir}/state/pause_requested"; sync`, {
      timeoutMs: 15_000,
    }).catch(() => undefined);
    // Give qBittorrent / curl up to 6 seconds to settle
    for (let i = 0; i < 3; i++) {
      await sleep(2000);
      const check = await sh(
        sandbox,
        `cat "${entry.workDir}/status" 2>/dev/null || echo none`,
        { timeoutMs: 10_000 },
      ).catch(() => ({ stdout: "none" }));
      if (check.stdout.trim() === "paused_checkpoint") break;
    }
  } else {
    await sh(sandbox, "sync", { timeoutMs: 10_000 }).catch(() => undefined);
  }

  let snapKind: "full" | "filesystem" | "already" = "full";
  try {
    snapKind = await pauseSandboxSafe(sandbox);
  } catch (e) {
    await appendJobLogs(id, [
      `CYCLE: Pause notice (${friendlyError(e)}) — checking if sandbox already auto-paused.`,
    ]);
  }

  await recordCycleEvent(id, {
    cycle: oldCycle,
    at: new Date().toISOString(),
    event: "paused",
    note: `Snapshot saved (${snapKind}) after ${Math.round(elapsedSec / 60)}m; runtime clock reset.`,
    sandboxId,
  });

  // Brief pause so E2B control plane finishes snapshot transition
  await sleep(2500);

  const nextCycle = oldCycle + 1;
  await appendJobLogs(id, [
    `CYCLE: Resuming sandbox ${sandboxId} for Cycle #${nextCycle} (fresh ${Math.round(windowMs / 60_000)}m window)...`,
  ]);

  const { sandbox: resumed, rebooted } = await connectResilient(sandboxId, apiKey, windowMs);
  entry.sandbox = resumed;
  entry.cycleCount = nextCycle;
  entry.lastCycleAt = Date.now();

  await patchJobRecord(id, {
    status: mode === "pipeline" ? "running" : "uploading",
    cycleCount: nextCycle,
    cycleStartedAt: new Date(entry.lastCycleAt),
    expiresAt: new Date(entry.lastCycleAt + windowMs),
    pausedAt: null,
  });

  await recordCycleEvent(id, {
    cycle: nextCycle,
    at: new Date().toISOString(),
    event: rebooted ? "rebooted" : "resumed",
    note: rebooted
      ? `Cycle #${nextCycle} cold-booted from disk snapshot; resuming completed/partial checkpoints.`
      : `Cycle #${nextCycle} resumed with fresh ${Math.round(windowMs / 60_000)}m runtime window.`,
    sandboxId: resumed.sandboxId,
  });

  // Ensure background script is running (restart with RESUME=1 if checkpointed or rebooted)
  if (mode === "pipeline") {
    const aliveCheck = await sh(
      resumed,
      `${aliveCheckCmd(`${entry.workDir}/state/worker.pid`, procPattern)}; cat "${entry.workDir}/status" 2>/dev/null || echo none`,
      { timeoutMs: 15_000 },
    );
    const [aliveLine, stLine] = aliveCheck.stdout.split("\n").map((s) => s.trim());
    if (
      rebooted ||
      snapKind === "filesystem" ||
      aliveLine !== "alive" ||
      stLine === "paused_checkpoint"
    ) {
      await appendJobLogs(id, [
        `CYCLE: Restarting resumable pipeline (RESUME=1) — skipping all completed/relayed volumes.`,
      ]);
      await launchPipelineScript(
        resumed,
        home,
        entry.workDir,
        entry.runtimeEnvs,
        true,
        entry.relayRcloneConf,
        entry.relaySaJson,
      );
    } else {
      await sh(resumed, `rm -f "${entry.workDir}/state/pause_requested"`).catch(() => undefined);
    }
  }

  return resumed;
}

// ---------------------------------------------------------------- Live follower loop
type FollowOutcome = "done" | "done_relayed" | "partial_failed" | "failed" | "cancelled" | "paused";

async function follow(
  id: string,
  apiKey: string,
  initialSandbox: Sandbox,
  entry: RegistryEntry,
  o: {
    mode: "pipeline" | "upload";
    home: string;
    statusFile: string;
    logFile: string;
    procPattern: string;
    running: string[];
    endlessMode: boolean;
    windowMs: number;
    rotateMs: number;
  },
): Promise<{ outcome: FollowOutcome; sandbox: Sandbox }> {
  let sandbox = initialSandbox;
  let errors = 0;
  let dead = 0;
  let pollCount = 0;

  while (true) {
    if (entry.cancelled) return { outcome: "cancelled", sandbox };
    if (entry.pausing) return { outcome: "paused", sandbox };
    await sleep(3000);
    if (entry.cancelled) return { outcome: "cancelled", sandbox };
    if (entry.pausing) return { outcome: "paused", sandbox };
    pollCount++;

    // Proactive Endless Mode rotation before hitting E2B's continuous runtime cap
    if (o.endlessMode && Date.now() - entry.lastCycleAt >= o.rotateMs) {
      try {
        sandbox = await rotateSandboxCycle(
          id,
          apiKey,
          sandbox,
          entry,
          o.home,
          o.windowMs,
          o.mode,
          o.procPattern,
        );
        errors = 0;
        dead = 0;
        continue;
      } catch (e) {
        await appendJobLogs(id, [
          `CYCLE: Rotation error (${friendlyError(e)}) — retrying connection...`,
        ]);
      }
    }

    try {
      const pidFile =
        o.mode === "upload" ? `${entry.workDir}/state/upload.pid` : `${entry.workDir}/state/worker.pid`;
      const r = await sh(
        sandbox,
        `cat "${o.statusFile}" 2>/dev/null || echo none; ${aliveCheckCmd(pidFile, o.procPattern)}; tail -n +${entry.logOffset + 1} "${o.logFile}" 2>/dev/null | head -n 400`,
        { timeoutMs: 25_000 },
      );
      errors = 0;
      const lines = r.stdout.split("\n");
      const status = (lines[0] ?? "").trim();
      const alive = (lines[1] ?? "").trim() === "alive";
      const logLines = lines.slice(2);
      if (logLines.length && logLines[logLines.length - 1] === "") logLines.pop();
      entry.logOffset += logLines.length;
      if (logLines.length > 0) await appendJobLogs(id, logLines);

      // Update structured telemetry every 2nd poll (~6s) or on terminal status
      const isTerminal =
        status === "done" ||
        status === "done_relayed" ||
        status === "partial_failed" ||
        status === "failed";
      if (o.mode === "pipeline" && (pollCount % 2 === 0 || isTerminal)) {
        const row = await getJob(id);
        const existing = parseJsonSafe<JobProgress>(row?.progressJson);
        const telemetry = await readTelemetry(sandbox, entry.workDir, existing);
        if (telemetry) {
          await patchJobRecord(id, { progressJson: JSON.stringify(telemetry) });
        }
      }

      if (isTerminal && logLines.length < 400) {
        return { outcome: status as FollowOutcome, sandbox };
      }

      if (status === "paused_checkpoint" && !alive) {
        if (entry.pausing) return { outcome: "paused", sandbox };
        // Unexpected checkpoint without local pause flag — resume seamlessly
        await launchPipelineScript(
          sandbox,
          o.home,
          entry.workDir,
          entry.runtimeEnvs,
          true,
          entry.relayRcloneConf,
          entry.relaySaJson,
        );
        dead = 0;
        continue;
      }

      if (!alive && (status === "none" || o.running.includes(status))) {
        dead++;
        if (dead >= 3) {
          await appendJobLogs(id, [
            "ERROR: Sandbox worker stopped unexpectedly (possible out-of-memory or disk exhaustion). Keeping snapshot for inspection/resume.",
          ]);
          return { outcome: "failed", sandbox };
        }
      } else {
        dead = 0;
      }
    } catch (e) {
      errors++;
      // If E2B auto-paused the sandbox at timeout boundary, wake it automatically in Endless Mode!
      if (
        o.endlessMode &&
        (e instanceof SandboxNotRunningError || /not running|timeout|paused/i.test(String(e)))
      ) {
        try {
          await appendJobLogs(id, [
            "CYCLE: Sandbox paused at timeout boundary — waking snapshot automatically...",
          ]);
          const { sandbox: woken, rebooted } = await connectResilient(
            sandbox.sandboxId,
            apiKey,
            o.windowMs,
          );
          sandbox = woken;
          entry.sandbox = woken;
          const elapsedSec = Math.max(0, Math.round((Date.now() - entry.lastCycleAt) / 1000));
          entry.totalRuntimeSec += elapsedSec;
          entry.cycleCount += 1;
          entry.lastCycleAt = Date.now();
          await patchJobRecord(id, {
            cycleCount: entry.cycleCount,
            cycleStartedAt: new Date(entry.lastCycleAt),
            totalRuntimeSec: entry.totalRuntimeSec,
            expiresAt: new Date(entry.lastCycleAt + o.windowMs),
            status: o.mode === "pipeline" ? "running" : "uploading",
          });
          await recordCycleEvent(id, {
            cycle: entry.cycleCount,
            at: new Date().toISOString(),
            event: rebooted ? "rebooted" : "resumed",
            note: `Auto-resumed after timeout pause (Cycle #${entry.cycleCount}).`,
            sandboxId: woken.sandboxId,
          });
          if (o.mode === "pipeline" && rebooted) {
            await launchPipelineScript(
              woken,
              o.home,
              entry.workDir,
              entry.runtimeEnvs,
              true,
              entry.relayRcloneConf,
              entry.relaySaJson,
            );
          }
          errors = 0;
          continue;
        } catch {
          /* fall through to retry counter */
        }
      }
      if (errors >= 6) {
        throw new Error(`Lost contact with the sandbox: ${friendlyError(e)}`);
      }
    }
  }
}

async function finalizeOutcome(
  id: string,
  sandbox: Sandbox,
  entry: RegistryEntry,
  outcome: FollowOutcome,
  relayDestLabel: string | null,
) {
  const totalSec =
    entry.totalRuntimeSec + Math.max(0, Math.round((Date.now() - entry.lastCycleAt) / 1000));

  if (outcome === "cancelled" || outcome === "paused") return;

  if (outcome === "done_relayed") {
    const resTarget =
      (await sh(sandbox, `cat "${entry.workDir}/result.txt" 2>/dev/null || true`)).stdout.trim() ||
      relayDestLabel ||
      "cloud remote";
    const row = await getJob(id);
    const prog = parseJsonSafe<JobProgress>(row?.progressJson);
    await patchJobRecord(id, {
      status: "delivered",
      deliveredTo: relayDestLabel ?? resTarget,
      resultPath: resTarget,
      resultName: `${prog?.relayedVolumes ?? prog?.totalVolumes ?? 1} item(s) relayed`,
      resultSize: prog?.downloadedBytes ?? null,
      totalRuntimeSec: totalSec,
      error: null,
    });
    await appendJobLogs(id, [
      `DONE: All volumes streamed directly to ${relayDestLabel ?? resTarget}. Closing sandbox to stop compute billing.`,
    ]);
    await sandbox.kill().catch(() => undefined);
    return;
  }

  if (outcome === "partial_failed") {
    // Pause sandbox instead of killing so completed volumes are preserved at $0/hr!
    const snap = await pauseSandboxSafe(sandbox).catch(() => "already");
    await patchJobRecord(id, {
      status: "paused",
      pausedAt: new Date(),
      totalRuntimeSec: totalSec,
      error:
        "Some archive volumes failed. Completed volumes are safely paused in your sandbox ($0/hr compute). Inspect the Volumes tab to retry or swap expired URLs.",
    });
    await appendJobLogs(id, [
      `PAUSED: Sandbox snapshot saved (${snap}). Fix or retry failed volumes without re-downloading completed parts.`,
    ]);
    return;
  }

  if (outcome === "failed") {
    // Keep paused snapshot when possible so user can retry or inspect!
    const snap = await pauseSandboxSafe(sandbox).catch(() => null);
    await patchJobRecord(id, {
      status: "failed",
      pausedAt: snap ? new Date() : null,
      totalRuntimeSec: totalSec,
      error: snap
        ? "Sandbox task failed (snapshot paused so completed files are preserved — you can Resume/Retry or Destroy)."
        : "The sandbox job failed. See the terminal log for details.",
    });
    if (!snap) await sandbox.kill().catch(() => undefined);
    return;
  }

  // outcome === "done"
  const resultPath = (await sh(sandbox, `cat "${entry.workDir}/result.txt"`)).stdout.trim();
  const isFolder =
    (await sh(sandbox, `[ -d "$P" ] && echo 1 || echo 0`, { envs: { P: resultPath } })).stdout.trim() ===
    "1";
  const sizeStr = isFolder
    ? (await sh(sandbox, `du -sb "$P" | awk '{print $1}'`, { envs: { P: resultPath } })).stdout.trim()
    : (await sh(sandbox, `stat -c %s "$P"`, { envs: { P: resultPath } })).stdout.trim();
  const size = Number(sizeStr);

  const row = await getJob(id);
  const existing = parseJsonSafe<JobProgress>(row?.progressJson);
  const telemetry = await readTelemetry(sandbox, entry.workDir, existing);
  if (telemetry) {
    telemetry.isFolderResult = isFolder;
    telemetry.phase = "done";
  }

  await patchJobRecord(id, {
    status: "ready",
    resultPath,
    resultName: resultPath.split("/").pop() ?? "result",
    resultSize: Number.isFinite(size) && size > 0 ? size : null,
    totalRuntimeSec: totalSec,
    progressJson: telemetry ? JSON.stringify(telemetry) : undefined,
    error: null,
  });
}

// ---------------------------------------------------------------- Main pipeline start
/**
 * Synchronously provisions the E2B sandbox, uploads manifest.tsv + metadata, and starts
 * `run.sh` detached inside the VM. Returns a background `follow` thunk suitable for
 * Next.js `after()` so Vercel serverless requests immediately return a live `sandboxId`
 * (and immediately surface any E2B auth/quota/config errors!).
 */
export async function startJob(
  id: string,
  apiKey: string,
  input: JobInput,
): Promise<() => Promise<void>> {
  const initialWindow = computeWindowConfig(
    input.endlessMode,
    input.windowMinutes,
    input.rotateAtMinutes,
  );

  const entries: ManifestEntry[] =
    input.type === "rar" ? buildManifestEntries(input.urls, input.nameHints) : [];
  const bundleBase =
    safeName(input.label, "download").replace(
      /(\.part\d+\.rar|\.rar|\.7z(\.\d{3})?|\.zip(\.\d{3})?)$/i,
      "",
    ) || "download";

  const entry: RegistryEntry = {
    cancelled: false,
    pausing: false,
    logOffset: 0,
    lastCycleAt: Date.now(),
    totalRuntimeSec: 0,
    cycleCount: 1,
    workDir: "",
    runtimeEnvs: {},
  };
  registry.set(id, entry);

  try {
    await patchJobRecord(id, {
      status: "running",
      endlessMode: input.endlessMode,
      windowMinutes: initialWindow.windowMinutes,
      cycleCount: 1,
      deliveryMode: input.deliveryMode,
    });
    await appendJobLogs(id, [
      `Provisioning E2B sandbox (${initialWindow.windowMinutes}m window · ${
        input.endlessMode
          ? `Endless Mode ON — auto pause/resume every ${initialWindow.rotateAtMinutes}m`
          : "Single-shot mode"
      })...`,
    ]);

    const { sandbox, persistenceEnabled, effectiveWindowMs } = await createPersistentSandbox(
      id,
      apiKey,
      initialWindow.windowMs,
      input.endlessMode,
      input.volumeName,
      input.label,
    );
    const { windowMinutes, rotateAtMinutes, windowMs, rotateMs } = computeWindowConfig(
      input.endlessMode,
      Math.round(effectiveWindowMs / 60_000),
      effectiveWindowMs < initialWindow.windowMs ? undefined : input.rotateAtMinutes,
    );

    entry.sandbox = sandbox;
    entry.lastCycleAt = Date.now();

    if (entry.cancelled) {
      await sandbox.kill().catch(() => undefined);
      registry.delete(id);
      return async () => undefined;
    }

    const home = (await sh(sandbox, "echo $HOME")).stdout.trim() || "/home/user";
    const workDir = input.volumeName.trim() ? `/mnt/fetch-vol/job-${id.slice(0, 8)}` : `${home}/job`;
    entry.workDir = workDir;

    const relay =
      input.deliveryMode === "relay"
        ? buildRelayConfig(input.relayDest, bundleBase, workDir)
        : { envs: {}, label: null };
    entry.relayRcloneConf = relay.rcloneConf;
    entry.relaySaJson = relay.saJson;

    const manifestMeta: JobManifestMeta = {
      entries,
      sourceUrl: input.type === "rar" ? undefined : input.urls[0],
      concurrency: input.concurrency,
      bundleMode: input.bundleMode,
      deliveryMode: input.deliveryMode,
      endlessMode: input.endlessMode,
      windowMinutes,
      rotateAtMinutes,
      relayWatermarkMb: input.relayWatermarkMb,
      relayExtractSingle: input.relayExtractSingle,
      relayDestLabel: relay.label,
      volumeName: input.volumeName.trim() || null,
      workDir,
      hasPassword: Boolean(input.password),
      hasCustomHeaders: Boolean(input.customHeaders.trim()),
    };

    const initProgress = createEmptyProgress(input.type === "rar" ? entries.length : 1);
    initProgress.cycleEvents = [
      {
        cycle: 1,
        at: new Date().toISOString(),
        event: "started",
        note: `Sandbox booted (${windowMinutes}m window${persistenceEnabled ? ", auto-pause persistence active" : ""}).`,
        sandboxId: sandbox.sandboxId,
      },
    ];

    await sh(sandbox, `rm -rf "${workDir}" "${home}/run.log" && mkdir -p "${workDir}/secrets" "${workDir}/meta"`);

    // Persist non-secret job descriptor inside the sandbox so any browser/Lambda can reattach cleanly
    await sandbox.files.write(
      `${workDir}/meta/job.json`,
      JSON.stringify({
        id,
        sourceType: input.type,
        sourceLabel: input.label,
        pageUrl: input.pageUrl || null,
        client: input.type === "rar" ? null : input.client,
        endlessMode: input.endlessMode,
        windowMinutes,
        deliveryMode: input.deliveryMode,
        manifest: manifestMeta,
        createdAt: new Date().toISOString(),
      }),
    );

    // Write manifest directly to disk (avoids ARG_MAX / E2BIG env var limits on hundreds of .rar/Drive files!)
    if (input.type === "rar") {
      const tsv = serializeManifestTsv(entries);
      await sandbox.files.write(`${workDir}/manifest.tsv`, tsv);
      await appendJobLogs(id, [
        `Sandbox ${sandbox.sandboxId} is up${persistenceEnabled ? " (lifecycle: onTimeout=pause, autoResume=true)" : ""}.`,
        input.volumeName.trim()
          ? `Mounted E2B persistent volume "${input.volumeName.trim()}" at /mnt/fetch-vol.`
          : `Workspace: ${workDir}`,
        `Wrote manifest.tsv (${entries.length} item${entries.length === 1 ? "" : "s"}, ${(tsv.length / 1024).toFixed(1)} KB).`,
      ]);
    } else {
      await appendJobLogs(id, [
        `Sandbox ${sandbox.sandboxId} is up${persistenceEnabled ? " (lifecycle: onTimeout=pause, autoResume=true)" : ""}.`,
        input.volumeName.trim()
          ? `Mounted E2B persistent volume "${input.volumeName.trim()}" at /mnt/fetch-vol.`
          : `Workspace: ${workDir}`,
      ]);
    }

    if (input.customHeaders.trim()) {
      await sandbox.files.write(`${workDir}/secrets/headers.txt`, input.customHeaders.trim() + "\n");
      await sh(sandbox, `chmod 600 "${workDir}/secrets/headers.txt"`);
    }

    const gdriveBareToken = extractBareGDriveToken(input.gdriveToken, input.relayDest);

    const envs: Record<string, string> = {
      WORK_DIR: workDir,
      SRC_TYPE: input.type,
      TORRENT_CLIENT: input.client,
      ARCHIVE_PASSWORD: input.password,
      PAGE_URL: input.pageUrl,
      BUNDLE_NAME: bundleBase,
      BUNDLE_MODE: input.bundleMode,
      DELIVERY_MODE: input.deliveryMode,
      CONCURRENCY: String(Math.min(Math.max(input.concurrency || 3, 1), 6)),
      RELAY_WATERMARK_MB: String(Math.max(input.relayWatermarkMb || 3072, 512)),
      RELAY_EXTRACT_SINGLE: input.relayExtractSingle ? "1" : "0",
      MAGNET: input.type === "magnet" ? input.urls[0] : "",
      TORRENT_URL: input.type === "torrent" ? input.urls[0] : "",
      ...(gdriveBareToken ? { GDRIVE_ACCESS_TOKEN: gdriveBareToken } : {}),
      ...relay.envs,
    };
    entry.runtimeEnvs = envs;

    await launchPipelineScript(sandbox, home, workDir, envs, false, relay.rcloneConf, relay.saJson);

    await patchJobRecord(id, {
      sandboxId: sandbox.sandboxId,
      windowMinutes,
      cycleStartedAt: new Date(entry.lastCycleAt),
      expiresAt: new Date(entry.lastCycleAt + windowMs),
      manifestJson: JSON.stringify(manifestMeta),
      progressJson: JSON.stringify(initProgress),
    });

    return async () => {
      try {
        const { outcome, sandbox: finalSandbox } = await follow(id, apiKey, sandbox, entry, {
          mode: "pipeline",
          home,
          statusFile: `${workDir}/status`,
          logFile: `${home}/run.log`,
          procPattern: `[b]ash ${home}/run.sh`,
          running: ["running"],
          endlessMode: input.endlessMode,
          windowMs,
          rotateMs,
        });
        await finalizeOutcome(id, finalSandbox, entry, outcome, relay.label);
      } catch (e) {
        if (entry.cancelled || entry.pausing) return;
        const msg = friendlyError(e);
        await appendJobLogs(id, [`ERROR: ${msg}`]).catch(() => undefined);
        await patchJobRecord(id, { status: "failed", error: msg }).catch(() => undefined);
      } finally {
        registry.delete(id);
      }
    };
  } catch (e) {
    registry.delete(id);
    if (entry.sandbox) {
      await entry.sandbox.kill().catch(() => undefined);
    }
    const msg = friendlyError(e);
    await appendJobLogs(id, [`ERROR: ${msg}`]).catch(() => undefined);
    await patchJobRecord(id, { status: "failed", error: msg }).catch(() => undefined);
    throw new Error(msg);
  }
}

export async function runJob(id: string, apiKey: string, input: JobInput) {
  const followTask = await startJob(id, apiKey, input);
  await followTask();
}

// ---------------------------------------------------------------- Manual Pause ($0/hr compute!)
export async function pauseJob(id: string, apiKey: string): Promise<{ ok: boolean; error?: string }> {
  const row = await getJob(id);
  if (!row || !row.sandboxId) return { ok: false, error: "No active sandbox to pause." };

  const entry = registry.get(id);
  if (entry) entry.pausing = true;

  try {
    const sandbox = entry?.sandbox ?? (await connectResilient(row.sandboxId, apiKey)).sandbox;
    const manifest = parseJsonSafe<JobManifestMeta>(row.manifestJson);
    const workDir = entry?.workDir || manifest?.workDir || "/home/user/job";

    await appendJobLogs(id, ["", "PAUSE: Checkpointing active transfers and pausing sandbox..."]);
    await sh(sandbox, `touch "${workDir}/state/pause_requested"; sync`, { timeoutMs: 12_000 }).catch(
      () => undefined,
    );
    await sleep(2500);

    const snap = await pauseSandboxSafe(sandbox);
    const elapsed = row.cycleStartedAt
      ? Math.max(0, Math.round((Date.now() - row.cycleStartedAt.getTime()) / 1000))
      : 0;

    await patchJobRecord(id, {
      status: "paused",
      pausedAt: new Date(),
      totalRuntimeSec: row.totalRuntimeSec + elapsed,
      error: null,
    });
    await recordCycleEvent(
      id,
      {
        cycle: row.cycleCount,
        at: new Date().toISOString(),
        event: "manual_pause",
        note: `Manually paused (${snap} snapshot). Compute billing stopped ($0/hr).`,
        sandboxId: row.sandboxId,
      },
      { phase: "paused" },
    );
    await appendJobLogs(id, [
      `PAUSE: Snapshot saved (${snap}). Compute billing stopped ($0/hr). Resume anytime with your E2B API key.`,
    ]);
    return { ok: true };
  } catch (e) {
    if (entry) entry.pausing = false;
    return { ok: false, error: friendlyError(e) };
  } finally {
    registry.delete(id);
  }
}

// ---------------------------------------------------------------- Resume / Retry failed parts
export async function startResumeJob(
  id: string,
  apiKey: string,
  opts: ResumeOptions = {},
): Promise<() => Promise<void>> {
  const row = await getJob(id);
  if (!row || !row.sandboxId) {
    throw new Error("This job does not have a resumable sandbox.");
  }
  if (registry.has(id)) return async () => undefined;

  const manifest = parseJsonSafe<JobManifestMeta>(row.manifestJson);
  const { windowMinutes, windowMs, rotateMs } = computeWindowConfig(
    row.endlessMode,
    row.windowMinutes,
    manifest?.rotateAtMinutes,
  );

  // Apply any patched URLs for expired/broken .rar volumes
  let updatedEntries = manifest?.entries ?? [];
  if (opts.urlOverrides && Object.keys(opts.urlOverrides).length > 0 && manifest) {
    updatedEntries = manifest.entries.map((item) => {
      const replacement = opts.urlOverrides?.[item.id]?.trim();
      return replacement ? { ...item, url: replacement } : item;
    });
    manifest.entries = updatedEntries;
  }

  const bundleBase =
    safeName(row.sourceLabel, "download").replace(
      /(\.part\d+\.rar|\.rar|\.7z(\.\d{3})?|\.zip(\.\d{3})?)$/i,
      "",
    ) || "download";

  const nextCycle = row.cycleCount + 1;
  const entry: RegistryEntry = {
    cancelled: false,
    pausing: false,
    logOffset: 0,
    lastCycleAt: Date.now(),
    totalRuntimeSec: row.totalRuntimeSec,
    cycleCount: nextCycle,
    workDir: manifest?.workDir || "/home/user/job",
    runtimeEnvs: {},
  };
  registry.set(id, entry);

  try {
    await patchJobRecord(id, {
      status: "running",
      error: null,
      pausedAt: null,
      manifestJson: manifest ? JSON.stringify(manifest) : row.manifestJson,
    });
    await appendJobLogs(id, [
      "",
      `RESUME: Waking sandbox ${row.sandboxId} for Cycle #${nextCycle} (fresh ${windowMinutes}m window)...`,
    ]);

    const { sandbox, rebooted } = await connectResilient(row.sandboxId, apiKey, windowMs);
    entry.sandbox = sandbox;
    entry.lastCycleAt = Date.now();

    const home = (await sh(sandbox, "echo $HOME")).stdout.trim() || "/home/user";
    const workDir = manifest?.workDir || `${home}/job`;
    entry.workDir = workDir;

    const relay =
      manifest?.deliveryMode === "relay"
        ? buildRelayConfig(opts.relayDest, bundleBase, workDir)
        : { envs: {}, label: manifest?.relayDestLabel ?? null };
    entry.relayRcloneConf = relay.rcloneConf;
    entry.relaySaJson = relay.saJson;

    // Count existing run.log lines so we don't duplicate old log output!
    const wcOut = await sh(sandbox, `wc -l < "${home}/run.log" 2>/dev/null || echo 0`);
    entry.logOffset = Math.max(0, parseInt(wcOut.stdout.trim(), 10) || 0);

    await patchJobRecord(id, {
      cycleCount: nextCycle,
      cycleStartedAt: new Date(entry.lastCycleAt),
      expiresAt: new Date(entry.lastCycleAt + windowMs),
    });

    await recordCycleEvent(id, {
      cycle: nextCycle,
      at: new Date().toISOString(),
      event: rebooted ? "rebooted" : "manual_resume",
      note: rebooted
        ? `Resumed via reboot into Cycle #${nextCycle}.`
        : `Resumed snapshot into Cycle #${nextCycle} (fresh ${windowMinutes}m window).`,
      sandboxId: sandbox.sandboxId,
    });

    // Update manifest.tsv with any overridden URLs and clear failed markers to retry them
    if (row.sourceType === "rar" && updatedEntries.length > 0) {
      await sandbox.files.write(`${workDir}/manifest.tsv`, serializeManifestTsv(updatedEntries));
      await sh(sandbox, `rm -rf "${workDir}/state/failed"/*`);
      const overrideCount = opts.urlOverrides ? Object.keys(opts.urlOverrides).length : 0;
      if (overrideCount > 0) {
        await appendJobLogs(id, [`RESUME: Updated ${overrideCount} volume URL(s) in manifest.tsv.`]);
      }
    }

    if (opts.customHeaders?.trim()) {
      await sh(sandbox, `mkdir -p "${workDir}/secrets"`);
      await sandbox.files.write(`${workDir}/secrets/headers.txt`, opts.customHeaders.trim() + "\n");
      await sh(sandbox, `chmod 600 "${workDir}/secrets/headers.txt"`);
    }

    const gdriveBareToken = extractBareGDriveToken(opts.gdriveToken, opts.relayDest);

    const envs: Record<string, string> = {
      WORK_DIR: workDir,
      SRC_TYPE: row.sourceType,
      TORRENT_CLIENT: row.client || "qbittorrent",
      ARCHIVE_PASSWORD: opts.password ?? "",
      PAGE_URL: row.pageUrl ?? "",
      BUNDLE_NAME: bundleBase,
      BUNDLE_MODE: manifest?.bundleMode ?? "auto",
      DELIVERY_MODE: manifest?.deliveryMode ?? "sandbox",
      CONCURRENCY: String(manifest?.concurrency ?? 3),
      RELAY_WATERMARK_MB: String(manifest?.relayWatermarkMb ?? 3072),
      RELAY_EXTRACT_SINGLE: manifest?.relayExtractSingle ? "1" : "0",
      MAGNET: row.sourceType === "magnet" ? manifest?.sourceUrl ?? "" : "",
      TORRENT_URL: row.sourceType === "torrent" ? manifest?.sourceUrl ?? "" : "",
      ...(gdriveBareToken ? { GDRIVE_ACCESS_TOKEN: gdriveBareToken } : {}),
      ...relay.envs,
    };
    entry.runtimeEnvs = envs;

    const procPattern = `[b]ash ${home}/run.sh`;
    const check = await sh(
      sandbox,
      `${aliveCheckCmd(`${workDir}/state/worker.pid`, procPattern)}; cat "${workDir}/status" 2>/dev/null || echo none`,
    );
    const [aliveLine, stLine] = check.stdout.split("\n").map((s) => s.trim());

    if (aliveLine !== "alive" || stLine !== "running") {
      await launchPipelineScript(sandbox, home, workDir, envs, true, relay.rcloneConf, relay.saJson);
    }

    return async () => {
      try {
        const { outcome, sandbox: finalSandbox } = await follow(id, apiKey, sandbox, entry, {
          mode: "pipeline",
          home,
          statusFile: `${workDir}/status`,
          logFile: `${home}/run.log`,
          procPattern,
          running: ["running"],
          endlessMode: row.endlessMode,
          windowMs,
          rotateMs,
        });
        await finalizeOutcome(id, finalSandbox, entry, outcome, relay.label);
      } catch (e) {
        if (entry.cancelled || entry.pausing) return;
        const msg = friendlyError(e);
        await appendJobLogs(id, [`ERROR: ${msg}`]).catch(() => undefined);
        await patchJobRecord(id, { status: "failed", error: msg }).catch(() => undefined);
      } finally {
        registry.delete(id);
      }
    };
  } catch (e) {
    registry.delete(id);
    const msg = friendlyError(e);
    await appendJobLogs(id, [`ERROR: ${msg}`]).catch(() => undefined);
    await patchJobRecord(id, { status: row.status, error: msg }).catch(() => undefined);
    throw new Error(msg);
  }
}

export async function resumeJob(id: string, apiKey: string, opts: ResumeOptions = {}) {
  const followTask = await startResumeJob(id, apiKey, opts);
  await followTask();
}

// ---------------------------------------------------------------- Sandbox Handoff (fresh VM skipping completed/relayed parts!)
export async function handoffJob(id: string, apiKey: string, opts: ResumeOptions = {}) {
  const row = await getJob(id);
  if (!row) throw new Error("Job not found.");
  const manifest = parseJsonSafe<JobManifestMeta>(row.manifestJson);
  const progress = parseJsonSafe<JobProgress>(row.progressJson);
  if (!manifest) throw new Error("This job has no saved manifest for handoff.");

  const skipIds = new Set<string>(
    manifest.deliveryMode === "relay" ? progress?.relayedIds ?? [] : [],
  );
  const overrides = opts.urlOverrides ?? {};
  const remaining = manifest.entries
    .filter((e) => !skipIds.has(e.id))
    .map((e) => (overrides[e.id]?.trim() ? { ...e, url: overrides[e.id].trim() } : e));

  if (row.sourceType === "rar" && remaining.length === 0) {
    throw new Error("All volumes have already been relayed to the cloud.");
  }

  await appendJobLogs(id, [
    "",
    `HANDOFF: Spinning up a fresh E2B sandbox (${
      skipIds.size > 0
        ? `skipping ${skipIds.size} already-relayed volume(s), ${remaining.length} remaining`
        : `${row.sourceType === "rar" ? remaining.length : 1} item(s)`
    })...`,
  ]);

  const input: JobInput = {
    type: row.sourceType as SourceType,
    urls:
      row.sourceType === "rar"
        ? remaining.map((r) => r.url)
        : [manifest.sourceUrl ?? ""].filter(Boolean),
    client: (row.client as TorrentClient) || "qbittorrent",
    password: opts.password ?? "",
    customHeaders: opts.customHeaders ?? "",
    gdriveToken: opts.gdriveToken ?? "",
    pageUrl: row.pageUrl ?? "",
    label: row.sourceLabel,
    endlessMode: row.endlessMode,
    windowMinutes: row.windowMinutes,
    rotateAtMinutes: manifest.rotateAtMinutes,
    concurrency: manifest.concurrency,
    bundleMode: manifest.bundleMode,
    deliveryMode: manifest.deliveryMode,
    relayWatermarkMb: manifest.relayWatermarkMb,
    relayExtractSingle: manifest.relayExtractSingle,
    relayDest: opts.relayDest,
    volumeName: manifest.volumeName ?? "",
  };

  return await startJob(id, apiKey, input);
}

// ---------------------------------------------------------------- Serverless heartbeat tick (for Vercel / restarts)
export async function tickJob(id: string, apiKey: string): Promise<void> {
  // If this Node server is already actively following the job in RAM, skip!
  if (registry.has(id)) return;
  const row = await getJob(id);
  if (!row || !row.sandboxId) return;
  if (!["queued", "running", "cycling", "uploading"].includes(row.status)) return;

  const manifest = parseJsonSafe<JobManifestMeta>(row.manifestJson);
  const { windowMs, rotateMs } = computeWindowConfig(
    row.endlessMode,
    row.windowMinutes,
    manifest?.rotateAtMinutes,
  );

  const workDir = manifest?.workDir || "/home/user/job";
  const { sandbox, rebooted } = await connectResilient(row.sandboxId, apiKey, windowMs);
  const home = (await sh(sandbox, "echo $HOME")).stdout.trim() || "/home/user";
  const isUpload = row.status === "uploading";
  const procPattern = isUpload ? `[b]ash ${home}/upload.sh` : `[b]ash ${home}/run.sh`;
  const pidFile = isUpload ? `${workDir}/state/upload.pid` : `${workDir}/state/worker.pid`;

  // Check if proactive rotation is due in serverless mode
  const cycleAge = row.cycleStartedAt ? Date.now() - row.cycleStartedAt.getTime() : 0;
  if (row.endlessMode && cycleAge >= rotateMs) {
    const tempEntry: RegistryEntry = {
      cancelled: false,
      pausing: false,
      sandbox,
      logOffset: 0,
      lastCycleAt: row.cycleStartedAt?.getTime() ?? Date.now(),
      totalRuntimeSec: row.totalRuntimeSec,
      cycleCount: row.cycleCount,
      workDir,
      runtimeEnvs: {
        WORK_DIR: workDir,
        SRC_TYPE: row.sourceType,
        TORRENT_CLIENT: row.client || "qbittorrent",
        PAGE_URL: row.pageUrl ?? "",
        BUNDLE_NAME: safeName(row.sourceLabel, "download"),
        BUNDLE_MODE: manifest?.bundleMode ?? "auto",
        DELIVERY_MODE: manifest?.deliveryMode ?? "sandbox",
        CONCURRENCY: String(manifest?.concurrency ?? 3),
        RELAY_WATERMARK_MB: String(manifest?.relayWatermarkMb ?? 3072),
        RELAY_EXTRACT_SINGLE: manifest?.relayExtractSingle ? "1" : "0",
        MAGNET: row.sourceType === "magnet" ? manifest?.sourceUrl ?? "" : "",
        TORRENT_URL: row.sourceType === "torrent" ? manifest?.sourceUrl ?? "" : "",
      },
    };
    await rotateSandboxCycle(
      id,
      apiKey,
      sandbox,
      tempEntry,
      home,
      windowMs,
      isUpload ? "upload" : "pipeline",
      procPattern,
    );
    return;
  }

  // Pull status, liveness, and up to last 600 log lines from sandbox
  const statusFile = isUpload ? `${workDir}/upload_status` : `${workDir}/status`;
  const logFile = isUpload ? `${home}/upload.log` : `${home}/run.log`;
  const r = await sh(
    sandbox,
    `cat "${statusFile}" 2>/dev/null || echo none; ${aliveCheckCmd(pidFile, procPattern)}; tail -n 600 "${logFile}" 2>/dev/null || true`,
    { timeoutMs: 25_000 },
  );
  const lines = r.stdout.split("\n");
  const status = (lines[0] ?? "").trim();
  const alive = (lines[1] ?? "").trim() === "alive";
  const logBody = lines.slice(2).join("\n").trimEnd();

  // If sandbox rebooted or paused at checkpoint during active pipeline, restart resumable script
  if (!isUpload && (rebooted || (status === "paused_checkpoint" && !alive))) {
    const resumeEnvs: Record<string, string> = {
      WORK_DIR: workDir,
      SRC_TYPE: row.sourceType,
      TORRENT_CLIENT: row.client || "qbittorrent",
      PAGE_URL: row.pageUrl ?? "",
      BUNDLE_NAME: safeName(row.sourceLabel, "download"),
      BUNDLE_MODE: manifest?.bundleMode ?? "auto",
      DELIVERY_MODE: manifest?.deliveryMode ?? "sandbox",
      CONCURRENCY: String(manifest?.concurrency ?? 3),
      RELAY_WATERMARK_MB: String(manifest?.relayWatermarkMb ?? 3072),
      RELAY_EXTRACT_SINGLE: manifest?.relayExtractSingle ? "1" : "0",
      MAGNET: row.sourceType === "magnet" ? manifest?.sourceUrl ?? "" : "",
      TORRENT_URL: row.sourceType === "torrent" ? manifest?.sourceUrl ?? "" : "",
    };
    await launchPipelineScript(sandbox, home, workDir, resumeEnvs, true);
    await appendJobLogs(id, ["CYCLE: Detected snapshot wake/reboot — restarted resumable pipeline (RESUME=1)."]);
  }

  const existing = parseJsonSafe<JobProgress>(row.progressJson);
  const telemetry = isUpload ? existing : await readTelemetry(sandbox, workDir, existing);

  const patch: Partial<typeof import("@/db/schema").jobs.$inferInsert> = {};
  if (row.status === "queued" && status === "running") {
    patch.status = "running";
  }
  if (telemetry) patch.progressJson = JSON.stringify(telemetry);
  if (logBody) {
    // Keep non-empty boot header line(s) from DB if run.log doesn't include them, avoiding flickering overwrites
    const normalized = logBody + "\n";
    if (!isUpload) {
      patch.logs = normalized;
    } else {
      const marker = "--- Streaming final artifact to cloud storage ---";
      const idx = row.logs.lastIndexOf(marker);
      const prefix = idx >= 0 ? row.logs.slice(0, idx + marker.length) + "\n" : "";
      patch.logs = prefix + normalized;
    }
  }

  const elapsedSec = row.cycleStartedAt
    ? row.totalRuntimeSec + Math.max(0, Math.round((Date.now() - row.cycleStartedAt.getTime()) / 1000))
    : row.totalRuntimeSec;

  if (status === "done" && !isUpload) {
    const resultPath = (await sh(sandbox, `cat "${workDir}/result.txt"`)).stdout.trim();
    const isFolder =
      (await sh(sandbox, `[ -d "$P" ] && echo 1 || echo 0`, { envs: { P: resultPath } })).stdout.trim() ===
      "1";
    const sizeStr = isFolder
      ? (await sh(sandbox, `du -sb "$P" | awk '{print $1}'`, { envs: { P: resultPath } })).stdout.trim()
      : (await sh(sandbox, `stat -c %s "$P"`, { envs: { P: resultPath } })).stdout.trim();
    const size = Number(sizeStr);
    if (telemetry) {
      telemetry.isFolderResult = isFolder;
      telemetry.phase = "done";
      patch.progressJson = JSON.stringify(telemetry);
    }
    patch.status = "ready";
    patch.resultPath = resultPath;
    patch.resultName = resultPath.split("/").pop() ?? "result";
    patch.resultSize = Number.isFinite(size) && size > 0 ? size : null;
    patch.totalRuntimeSec = elapsedSec;
    patch.error = null;
  } else if (status === "done_relayed") {
    const resTarget =
      (await sh(sandbox, `cat "${workDir}/result.txt" 2>/dev/null || true`)).stdout.trim() ||
      manifest?.relayDestLabel ||
      "cloud remote";
    patch.status = "delivered";
    patch.deliveredTo = manifest?.relayDestLabel ?? resTarget;
    patch.resultPath = resTarget;
    patch.resultName = `${telemetry?.relayedVolumes ?? telemetry?.totalVolumes ?? 1} item(s) relayed`;
    patch.resultSize = telemetry?.downloadedBytes ?? null;
    patch.totalRuntimeSec = elapsedSec;
    patch.error = null;
    await sandbox.kill().catch(() => undefined);
  } else if (status === "partial_failed") {
    await pauseSandboxSafe(sandbox).catch(() => undefined);
    patch.status = "paused";
    patch.pausedAt = new Date();
    patch.totalRuntimeSec = elapsedSec;
    patch.error =
      "Some items failed. Completed files are safely paused in your sandbox ($0/hr compute). Inspect the Volumes tab to retry or swap URLs.";
  } else if (status === "failed") {
    if (isUpload) {
      patch.status = "ready";
      patch.error =
        "Cloud upload failed. See the terminal log — your artifact is still safe in the sandbox.";
    } else {
      const snap = await pauseSandboxSafe(sandbox).catch(() => null);
      patch.status = "failed";
      patch.pausedAt = snap ? new Date() : null;
      patch.totalRuntimeSec = elapsedSec;
      patch.error = snap
        ? "Sandbox task failed (snapshot paused so completed files are preserved — you can Resume/Retry or Destroy)."
        : "Sandbox job failed. See terminal log.";
    }
  } else if (status === "done" && isUpload) {
    patch.status = "delivered";
    patch.error = null;
    await sh(
      sandbox,
      `rm -f "${home}/.config/rclone/rclone.conf" "${workDir}/secrets/gdrive-sa.json"`,
    ).catch(() => undefined);
  } else if (!alive && status === "running" && !isUpload && cycleAge > 15_000) {
    // Re-check status once in case the worker exited cleanly right between commands
    const recheck = (await sh(sandbox, `cat "${statusFile}" 2>/dev/null || echo none`)).stdout.trim();
    if (recheck === "running") {
      const snap = await pauseSandboxSafe(sandbox).catch(() => null);
      patch.status = "failed";
      patch.pausedAt = snap ? new Date() : null;
      patch.error =
        "Sandbox worker stopped unexpectedly (possible OOM or disk full). Snapshot paused — click Resume to continue.";
    }
  }

  if (Object.keys(patch).length > 0) {
    await patchJobRecord(id, patch);
  }
}

// ---------------------------------------------------------------- Live E2B Sandbox Discovery & Attach
export type LiveSandboxSummary = {
  sandboxId: string;
  state: "running" | "paused";
  label: string;
  jobId: string | null;
  startedAt: string;
  endAt: string;
  cpuCount: number;
  memoryMB: number;
};

export async function listUserSandboxes(apiKey: string): Promise<LiveSandboxSummary[]> {
  const paginator = Sandbox.list({
    apiKey,
    query: {
      metadata: { app: "fetch-agent" },
      state: ["running", "paused"],
    },
    limit: 25,
  });
  const items = await paginator.nextItems();
  return items.map((s) => ({
    sandboxId: s.sandboxId,
    state: s.state,
    label: s.metadata?.label || `Sandbox ${s.sandboxId.slice(0, 12)}`,
    jobId: s.metadata?.job || null,
    startedAt: s.startedAt instanceof Date ? s.startedAt.toISOString() : String(s.startedAt),
    endAt: s.endAt instanceof Date ? s.endAt.toISOString() : String(s.endAt),
    cpuCount: s.cpuCount,
    memoryMB: s.memoryMB,
  }));
}

export async function inspectAndAttachSandbox(
  sandboxId: string,
  apiKey: string,
): Promise<{
  id: string;
  sandboxId: string;
  status: string;
  sourceType: string;
  sourceLabel: string;
  pageUrl: string | null;
  client: string | null;
  endlessMode: boolean;
  windowMinutes: number;
  deliveryMode: string;
  manifest: JobManifestMeta | null;
  progress: JobProgress | null;
  resultPath: string | null;
  resultName: string | null;
  resultSize: number | null;
  logs: string;
}> {
  const { sandbox } = await connectResilient(sandboxId, apiKey);
  const home = (await sh(sandbox, "echo $HOME")).stdout.trim() || "/home/user";
  // Find job metadata in either /mnt/fetch-vol/job-* or $HOME/job
  const metaProbe = await sh(
    sandbox,
    `for d in "${home}/job" /mnt/fetch-vol/job-*; do if [ -d "$d" ]; then echo "$d"; break; fi; done`,
  );
  const workDir = metaProbe.stdout.trim() || `${home}/job`;
  const metaRaw = (await sh(sandbox, `cat "${workDir}/meta/job.json" 2>/dev/null || true`)).stdout.trim();
  const meta = parseJsonSafe<{
    id?: string;
    sourceType?: string;
    sourceLabel?: string;
    pageUrl?: string | null;
    client?: string | null;
    endlessMode?: boolean;
    windowMinutes?: number;
    deliveryMode?: string;
    manifest?: JobManifestMeta;
  }>(metaRaw);

  const stRaw = (await sh(sandbox, `cat "${workDir}/status" 2>/dev/null || echo none`)).stdout.trim();
  const aliveRaw = (
    await sh(sandbox, aliveCheckCmd(`${workDir}/state/worker.pid`, `[b]ash ${home}/run.sh`))
  ).stdout.trim();
  const logsRaw = (await sh(sandbox, `tail -n 500 "${home}/run.log" 2>/dev/null || true`)).stdout;
  const telemetry = await readTelemetry(sandbox, workDir, null);

  let status = "running";
  let resultPath: string | null = null;
  let resultName: string | null = null;
  let resultSize: number | null = null;

  if (stRaw === "done") {
    status = "ready";
    resultPath = (await sh(sandbox, `cat "${workDir}/result.txt" 2>/dev/null || true`)).stdout.trim() || null;
    if (resultPath) {
      resultName = resultPath.split("/").pop() ?? "result";
      const sz = Number(
        (await sh(sandbox, `du -sb "$P" 2>/dev/null | awk '{print $1}'`, { envs: { P: resultPath } })).stdout.trim(),
      );
      if (Number.isFinite(sz) && sz > 0) resultSize = sz;
    }
  } else if (stRaw === "done_relayed") {
    status = "delivered";
  } else if (stRaw === "partial_failed" || stRaw === "paused_checkpoint") {
    status = "paused";
  } else if (stRaw === "failed" || (stRaw === "running" && aliveRaw !== "alive")) {
    status = "failed";
  }

  return {
    id:
      meta?.id && /^[0-9a-f-]{36}$/i.test(meta.id)
        ? meta.id
        : crypto.randomUUID(),
    sandboxId: sandbox.sandboxId,
    status,
    sourceType: meta?.sourceType ?? "rar",
    sourceLabel: meta?.sourceLabel ?? `Sandbox ${sandbox.sandboxId.slice(0, 12)}`,
    pageUrl: meta?.pageUrl ?? null,
    client: meta?.client ?? null,
    endlessMode: meta?.endlessMode !== false,
    windowMinutes: meta?.windowMinutes ?? 58,
    deliveryMode: meta?.deliveryMode ?? "sandbox",
    manifest: meta?.manifest ?? null,
    progress: telemetry,
    resultPath,
    resultName,
    resultSize,
    logs: logsRaw || `Attached to E2B sandbox ${sandbox.sandboxId} (status: ${stRaw}).\n`,
  };
}

// ---------------------------------------------------------------- Post-job Cloud upload
export async function startUploadJob(
  id: string,
  apiKey: string,
  sandboxId: string,
  filePath: string,
  dest: CloudDestination,
): Promise<() => Promise<void>> {
  const row = await getJob(id);
  const manifest = parseJsonSafe<JobManifestMeta>(row?.manifestJson);
  const { windowMs, rotateMs } = computeWindowConfig(
    row?.endlessMode ?? true,
    row?.windowMinutes ?? 58,
    manifest?.rotateAtMinutes,
  );

  const entry: RegistryEntry = {
    cancelled: false,
    pausing: false,
    logOffset: 0,
    lastCycleAt: Date.now(),
    totalRuntimeSec: row?.totalRuntimeSec ?? 0,
    cycleCount: row?.cycleCount ?? 1,
    workDir: manifest?.workDir || "/home/user/job",
    runtimeEnvs: {},
  };
  registry.set(id, entry);

  try {
    const label = describeDestination(dest);
    await patchJobRecord(id, { status: "uploading", deliveredTo: label, error: null });
    await appendJobLogs(id, ["", `--- Streaming final artifact to ${label} ---`]);
    const { sandbox } = await connectResilient(sandboxId, apiKey, windowMs);
    entry.sandbox = sandbox;
    const home = (await sh(sandbox, "echo $HOME")).stdout.trim() || "/home/user";
    const workDir = manifest?.workDir || `${home}/job`;
    entry.workDir = workDir;

    const envs: Record<string, string> = {
      WORK_DIR: workDir,
      FILE: filePath,
      UPLOAD_MODE: dest.mode,
    };

    if (dest.mode === "put") {
      envs.UPLOAD_URL = dest.url;
      envs.UPLOAD_HEADERS = dest.headers;
    } else if (dest.mode === "gdrive") {
      const gd = buildGDriveRcloneConfig(dest, `${workDir}/secrets/gdrive-sa.json`, undefined, {
        clientId: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      });
      if (gd.saJson) {
        await sh(sandbox, `mkdir -p "${workDir}/secrets"`);
        await sandbox.files.write(`${workDir}/secrets/gdrive-sa.json`, gd.saJson);
        await sh(sandbox, `chmod 600 "${workDir}/secrets/gdrive-sa.json"`);
      }
      await sh(sandbox, `mkdir -p "${home}/.config/rclone"`);
      await sandbox.files.write(`${home}/.config/rclone/rclone.conf`, gd.rcloneConf);
      await sh(sandbox, `chmod 600 "${home}/.config/rclone/rclone.conf"`);
      envs.RCLONE_DEST = gd.target;
    } else if (dest.mode === "s3") {
      const key = (dest.key.trim() || filePath.split("/").pop() || "file").replace(/^\/+/, "");
      envs.BUCKET = dest.bucket;
      envs.OBJECT_KEY = key;
      envs.RCLONE_CONFIG_DEST_TYPE = "s3";
      envs.RCLONE_CONFIG_DEST_PROVIDER = dest.endpoint ? "Other" : "AWS";
      envs.RCLONE_CONFIG_DEST_ACCESS_KEY_ID = dest.accessKeyId;
      envs.RCLONE_CONFIG_DEST_SECRET_ACCESS_KEY = dest.secretAccessKey;
      envs.RCLONE_CONFIG_DEST_ENV_AUTH = "false";
      if (dest.region) envs.RCLONE_CONFIG_DEST_REGION = dest.region;
      if (dest.endpoint) envs.RCLONE_CONFIG_DEST_ENDPOINT = dest.endpoint;
      if (dest.sessionToken) envs.RCLONE_CONFIG_DEST_SESSION_TOKEN = dest.sessionToken;
    } else {
      await sh(sandbox, `mkdir -p "${home}/.config/rclone"`);
      await sandbox.files.write(`${home}/.config/rclone/rclone.conf`, dest.config);
      await sh(sandbox, `chmod 600 "${home}/.config/rclone/rclone.conf"`);
      envs.RCLONE_DEST = dest.dest;
    }

    await sandbox.files.write(`${home}/upload.sh`, UPLOAD_SCRIPT);
    await sh(
      sandbox,
      `rm -f "${workDir}/upload_status" "${home}/upload.log"; mkdir -p "${workDir}/state"; setsid nohup bash "${home}/upload.sh" > "${home}/upload.log" 2>&1 < /dev/null & disown 2>/dev/null || true`,
      { envs },
    );

    return async () => {
      try {
        const { outcome, sandbox: finalSandbox } = await follow(id, apiKey, sandbox, entry, {
          mode: "upload",
          home,
          statusFile: `${workDir}/upload_status`,
          logFile: `${home}/upload.log`,
          procPattern: `[b]ash ${home}/upload.sh`,
          running: ["uploading"],
          endlessMode: row?.endlessMode ?? true,
          windowMs,
          rotateMs,
        });

        if (outcome === "cancelled" || outcome === "paused") return;
        if (outcome === "done") {
          await patchJobRecord(id, { status: "delivered", deliveredTo: label, error: null });
        } else {
          await patchJobRecord(id, {
            status: "ready",
            error: "Cloud upload failed. See the terminal log — your artifact is still safe in the sandbox.",
          });
        }
        await sh(
          finalSandbox,
          `rm -f "${home}/.config/rclone/rclone.conf" "${workDir}/secrets/gdrive-sa.json"`,
        ).catch(() => undefined);
      } catch (e) {
        if (entry.cancelled || entry.pausing) return;
        await appendJobLogs(id, [`ERROR: ${friendlyError(e)}`]).catch(() => undefined);
        await patchJobRecord(id, {
          status: "ready",
          error: `Cloud upload failed: ${friendlyError(e)}`,
        }).catch(() => undefined);
      } finally {
        registry.delete(id);
      }
    };
  } catch (e) {
    registry.delete(id);
    const msg = friendlyError(e);
    await appendJobLogs(id, [`ERROR: ${msg}`]).catch(() => undefined);
    await patchJobRecord(id, {
      status: "ready",
      error: `Cloud upload failed: ${msg}`,
    }).catch(() => undefined);
    throw new Error(msg);
  }
}

export async function runUpload(
  id: string,
  apiKey: string,
  sandboxId: string,
  filePath: string,
  dest: CloudDestination,
) {
  const followTask = await startUploadJob(id, apiKey, sandboxId, filePath, dest);
  await followTask();
}

// ---------------------------------------------------------------- Cancel / destroy
export async function stopJob(
  id: string,
  apiKey: string,
  sandboxId: string | null,
  final: "cancelled" | "closed",
) {
  const entry = registry.get(id);
  if (entry) {
    entry.cancelled = true;
    await entry.sandbox?.kill().catch(() => undefined);
  }
  if (sandboxId && apiKey) {
    await Sandbox.kill(sandboxId, { apiKey }).catch(() => undefined);
  }
  await appendJobLogs(id, [
    final === "cancelled" ? "Cancelled. Sandbox destroyed." : "Sandbox closed and cleaned up.",
  ]);
  await patchJobRecord(id, { status: final, error: null, pausedAt: null });
}
