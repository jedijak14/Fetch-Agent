import { after } from "next/server";
import { getJob, getOrRehydrateJob, serializeClientJob } from "@/db/store";
import {
  parseJsonSafe,
  type CloudDestination,
  type JobFallbackSnapshot,
  type JobManifestMeta,
} from "@/lib/client-types";
import { canAccessJob, resolveEffectiveCredentials } from "@/lib/auth";
import { validateCloudDestination } from "@/lib/dest-validate";
import { isHttpUrl } from "@/lib/rar-utils";
import { friendlyError, startResumeJob } from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const { apiKey, gdriveToken, auth } = await resolveEffectiveCredentials(
    req,
    body.apiKey,
    body.gdriveToken,
  );
  if (!apiKey) {
    return Response.json({ error: "Enter your E2B API key to resume this sandbox." }, { status: 400 });
  }

  const fallback =
    body.fallbackJob && typeof body.fallbackJob === "object"
      ? (body.fallbackJob as Partial<JobFallbackSnapshot>)
      : null;
  const job = await getOrRehydrateJob(id, fallback, auth?.user.id ?? null);
  if (!job || !canAccessJob(job, auth)) return Response.json({ error: "Job not found." }, { status: 404 });
  if (!job.sandboxId) {
    return Response.json(
      { error: "This job has no sandbox snapshot to resume. Use Handoff to start fresh." },
      { status: 409 },
    );
  }
  if (["running", "cycling", "uploading"].includes(job.status)) {
    return Response.json({ ok: true, job: serializeClientJob(job, false) });
  }

  const manifest = parseJsonSafe<JobManifestMeta>(job.manifestJson);
  let relayDest: CloudDestination | null = null;
  if (body.relayDest && typeof body.relayDest === "object") {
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
    if (!validated.ok) return Response.json({ error: validated.error }, { status: 400 });
    relayDest = validated.dest;
  } else if (manifest?.deliveryMode === "relay" && job.status === "paused") {
    return Response.json(
      {
        error:
          "Because cloud credentials are never stored in the database, re-enter your Cloud Relay destination to resume offloading.",
      },
      { status: 400 },
    );
  }

  const urlOverrides: Record<string, string> = {};
  if (body.urlOverrides && typeof body.urlOverrides === "object") {
    for (const [k, v] of Object.entries(body.urlOverrides as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) {
        if (!isHttpUrl(v.trim())) {
          return Response.json({ error: `Invalid replacement URL for ${k}.` }, { status: 400 });
        }
        urlOverrides[k] = v.trim();
      }
    }
  }

  try {
    const followTask = await startResumeJob(id, apiKey, {
      password: typeof body.password === "string" ? body.password : "",
      customHeaders: typeof body.customHeaders === "string" ? body.customHeaders : "",
      gdriveToken,
      urlOverrides,
      relayDest,
      retryFailedOnly: Boolean(body.retryFailedOnly),
    });
    after(async () => {
      await followTask();
    });
    const updated = (await getJob(id)) ?? job;
    return Response.json({ ok: true, job: serializeClientJob(updated, true) });
  } catch (e) {
    return Response.json({ error: friendlyError(e) }, { status: 502 });
  }
}
