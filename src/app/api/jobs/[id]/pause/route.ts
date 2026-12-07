import { getJob, getOrRehydrateJob, serializeClientJob } from "@/db/store";
import { canAccessJob, resolveEffectiveCredentials } from "@/lib/auth";
import type { JobFallbackSnapshot } from "@/lib/client-types";
import { pauseJob } from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as {
    apiKey?: string;
    fallbackJob?: Partial<JobFallbackSnapshot> | null;
  };
  const { apiKey, auth } = await resolveEffectiveCredentials(req, body.apiKey);
  if (!apiKey) {
    return Response.json({ error: "Enter your E2B API key to pause the sandbox." }, { status: 400 });
  }

  const job = await getOrRehydrateJob(id, body.fallbackJob, auth?.user.id ?? null);
  if (!job || !canAccessJob(job, auth)) return Response.json({ error: "Not found" }, { status: 404 });
  if (!job.sandboxId) {
    return Response.json({ error: "Sandbox has not started yet." }, { status: 409 });
  }
  if (job.status === "paused") {
    return Response.json({ ok: true, job: serializeClientJob(job, false) });
  }

  const result = await pauseJob(id, apiKey);
  if (!result.ok) {
    return Response.json({ error: result.error ?? "Failed to pause sandbox." }, { status: 502 });
  }
  const updated = (await getJob(id)) ?? job;
  return Response.json({ ok: true, job: serializeClientJob(updated, false) });
}
