import { after } from "next/server";
import {
  createJob,
  getJob,
  listJobs,
  serializeClientJob,
  serializeHistoryItem,
} from "@/db/store";
import {
  createEmptyProgress,
  type BundleMode,
  type CloudDestination,
  type DeliveryMode,
  type SourceType,
} from "@/lib/client-types";
import { getRequestAuth, resolveEffectiveCredentials } from "@/lib/auth";
import { validateCloudDestination } from "@/lib/dest-validate";
import { buildManifestEntries, isHttpUrl, isMagnetUrl } from "@/lib/rar-utils";
import { friendlyError, startJob, type JobInput } from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_RAR_VOLUMES = 2000;

export async function GET(req: Request) {
  const auth = await getRequestAuth(req);
  const rows = await listJobs(30, auth?.user.id ?? null);
  return Response.json({ jobs: rows.map(serializeHistoryItem) });
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  const { apiKey, gdriveToken, auth } = await resolveEffectiveCredentials(
    req,
    body.apiKey,
    body.gdriveToken,
  );
  if (!apiKey) {
    return Response.json(
      { error: "Enter your E2B API key first (or save one to your account in Settings)." },
      { status: 400 },
    );
  }

  const type = body.type as SourceType;
  if (!["rar", "magnet", "torrent"].includes(type)) {
    return Response.json({ error: "Choose an archive (.rar/.7z), magnet, or .torrent source." }, { status: 400 });
  }

  const rawUrls = Array.isArray(body.urls)
    ? body.urls.filter((u): u is string => typeof u === "string").map((u) => u.trim()).filter(Boolean)
    : [];
  const urls = [...new Set(rawUrls)];

  if (urls.length === 0) {
    return Response.json({ error: "No source links were selected." }, { status: 400 });
  }
  if (type === "rar") {
    if (urls.length > MAX_RAR_VOLUMES) {
      return Response.json(
        { error: `Maximum ${MAX_RAR_VOLUMES} archive volumes per task (received ${urls.length}).` },
        { status: 400 },
      );
    }
    const invalid = urls.find((u) => !isHttpUrl(u));
    if (invalid) {
      return Response.json(
        { error: `Every archive source must be an http(s) URL (invalid: ${invalid.slice(0, 60)}).` },
        { status: 400 },
      );
    }
  }
  if (type === "magnet" && !(urls.length === 1 && isMagnetUrl(urls[0]))) {
    return Response.json({ error: "That doesn't look like a valid magnet link." }, { status: 400 });
  }
  if (type === "torrent" && !(urls.length === 1 && isHttpUrl(urls[0]))) {
    return Response.json({ error: "The .torrent link must be an http(s) URL." }, { status: 400 });
  }

  const deliveryMode: DeliveryMode = body.deliveryMode === "relay" ? "relay" : "sandbox";
  const bundleMode: BundleMode =
    body.bundleMode === "compressed" || body.bundleMode === "folder" ? body.bundleMode : "auto";
  const endlessMode = body.endlessMode !== false; // default ON
  const windowMinutes = Math.min(Math.max(Math.round(Number(body.windowMinutes ?? body.ttlMinutes) || 58), 5), 1440);
  const rotateAtMinutes = body.rotateAtMinutes ? Number(body.rotateAtMinutes) : undefined;
  const concurrency = Math.min(Math.max(Math.round(Number(body.concurrency) || 3), 1), 6);
  const relayWatermarkMb = Math.min(Math.max(Math.round(Number(body.relayWatermarkMb) || 3072), 512), 40000);
  const relayExtractSingle = Boolean(body.relayExtractSingle);
  const volumeName =
    typeof body.volumeName === "string"
      ? body.volumeName.trim().replace(/[^A-Za-z0-9._-]/g, "").slice(0, 80)
      : "";

  let relayDest: CloudDestination | null = null;
  if (deliveryMode === "relay") {
    if (!body.relayDest || typeof body.relayDest !== "object") {
      return Response.json(
        { error: "Configure an S3/R2 bucket or rclone remote to use Cloud Relay mode." },
        { status: 400 },
      );
    }
    const rawRelay = { ...(body.relayDest as Record<string, unknown>) };
    if (
      rawRelay.mode === "gdrive" &&
      rawRelay.authMode !== "service_account" &&
      !(typeof rawRelay.token === "string" && rawRelay.token.trim()) &&
      gdriveToken
    ) {
      rawRelay.token = gdriveToken;
    }
    const validated = validateCloudDestination(rawRelay, {
      allowPut: false,
    });
    if (!validated.ok) {
      return Response.json({ error: validated.error }, { status: 400 });
    }
    relayDest = validated.dest;
  }

  const nameHints =
    body.nameHints && typeof body.nameHints === "object"
      ? (body.nameHints as Record<string, string>)
      : undefined;

  const label =
    typeof body.label === "string" && body.label.trim()
      ? body.label.trim().slice(0, 200)
      : urls[0].slice(0, 120);

  const input: JobInput = {
    type,
    urls,
    nameHints,
    client: body.client === "aria2" ? "aria2" : "qbittorrent",
    password: typeof body.password === "string" ? body.password : "",
    customHeaders: typeof body.customHeaders === "string" ? body.customHeaders : "",
    gdriveToken,
    pageUrl: typeof body.pageUrl === "string" && isHttpUrl(body.pageUrl) ? body.pageUrl : "",
    label,
    endlessMode,
    windowMinutes,
    rotateAtMinutes,
    concurrency,
    bundleMode,
    deliveryMode,
    relayWatermarkMb,
    relayExtractSingle,
    relayDest,
    volumeName,
  };

  const initialEntries = type === "rar" ? buildManifestEntries(urls, nameHints) : [];
  const initProgress = createEmptyProgress(type === "rar" ? initialEntries.length : 1);

  const job = await createJob({
    userId: auth?.user.id ?? null,
    status: "queued",
    sourceType: type,
    sourceLabel: label,
    pageUrl: input.pageUrl || null,
    client: type === "rar" ? null : input.client,
    endlessMode,
    windowMinutes,
    cycleCount: 1,
    deliveryMode,
    progressJson: JSON.stringify(initProgress),
    logs: `Task queued (${type === "rar" ? `${initialEntries.length} volume(s)` : type}, ${
      endlessMode ? "Endless Mode ON" : `${windowMinutes}m single-shot`
    }, ${deliveryMode === "relay" ? "Cloud Relay" : "Sandbox extract"}).\n`,
  });

  // Synchronously provision the E2B sandbox & launch run.sh BEFORE returning the response so:
  // 1) Auth/quota/config errors surface immediately instead of leaving a ghost spinning card.
  // 2) The client receives the live `sandboxId` right away (critical on stateless Vercel Lambdas).
  // 3) Only the long-running log follower runs inside Next.js after().
  try {
    const followTask = await startJob(job.id, apiKey, input);
    after(async () => {
      await followTask();
    });
    const started = (await getJob(job.id)) ?? job;
    return Response.json({
      id: started.id,
      job: serializeClientJob(started, true),
    });
  } catch (e) {
    const msg = friendlyError(e);
    const status = /api key|401|unauthor/i.test(msg)
      ? 401
      : /rate limit|quota|429/i.test(msg)
        ? 429
        : 502;
    return Response.json({ error: msg, id: job.id }, { status });
  }
}
