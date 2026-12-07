import { after } from "next/server";
import { getJob, getOrRehydrateJob, serializeClientJob } from "@/db/store";
import { canAccessJob, resolveEffectiveCredentials } from "@/lib/auth";
import type { JobFallbackSnapshot } from "@/lib/client-types";
import { validateCloudDestination } from "@/lib/dest-validate";
import { friendlyError, startUploadJob } from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  const { apiKey, gdriveToken, auth } = await resolveEffectiveCredentials(req, body.apiKey);
  if (!apiKey) {
    return Response.json({ error: "Enter your E2B API key first." }, { status: 400 });
  }

  const fallback =
    body.fallbackJob && typeof body.fallbackJob === "object"
      ? (body.fallbackJob as Partial<JobFallbackSnapshot>)
      : null;
  const job = await getOrRehydrateJob(id, fallback, auth?.user.id ?? null);
  if (
    !job ||
    !canAccessJob(job, auth) ||
    !job.sandboxId ||
    !job.resultPath ||
    !["ready", "delivered"].includes(job.status)
  ) {
    return Response.json(
      { error: "This artifact is not ready or the sandbox has already closed." },
      { status: 409 },
    );
  }

  const rawDest = { ...body };
  if (
    rawDest.mode === "gdrive" &&
    rawDest.authMode !== "service_account" &&
    !(typeof rawDest.token === "string" && rawDest.token.trim()) &&
    gdriveToken
  ) {
    rawDest.token = gdriveToken;
  }
  const validated = validateCloudDestination(rawDest, { allowPut: true });
  if (!validated.ok) {
    return Response.json({ error: validated.error }, { status: 400 });
  }

  try {
    const followTask = await startUploadJob(
      id,
      apiKey,
      job.sandboxId,
      job.resultPath,
      validated.dest,
    );
    after(async () => {
      await followTask();
    });
    const updated = (await getJob(id)) ?? job;
    return Response.json({ ok: true, job: serializeClientJob(updated, true) });
  } catch (e) {
    return Response.json({ error: friendlyError(e) }, { status: 502 });
  }
}
