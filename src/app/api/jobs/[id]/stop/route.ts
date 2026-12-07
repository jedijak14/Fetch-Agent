import { getJob, getOrRehydrateJob, serializeClientJob } from "@/db/store";
import { canAccessJob, resolveEffectiveCredentials } from "@/lib/auth";
import type { JobFallbackSnapshot } from "@/lib/client-types";
import { stopJob } from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as {
    apiKey?: string;
    fallbackJob?: Partial<JobFallbackSnapshot> | null;
  };
  const { apiKey, auth } = await resolveEffectiveCredentials(req, body.apiKey);
  const job = await getOrRehydrateJob(id, body.fallbackJob, auth?.user.id ?? null);
  if (!job || !canAccessJob(job, auth)) return Response.json({ error: "Not found" }, { status: 404 });

  if (job.status === "closed" || job.status === "cancelled") {
    return Response.json({ ok: true, job: serializeClientJob(job, false) });
  }
  const final = job.status === "ready" || job.status === "delivered" ? "closed" : "cancelled";
  await stopJob(id, apiKey, job.sandboxId, final);
  const updated = (await getJob(id)) ?? job;
  return Response.json({ ok: true, job: serializeClientJob(updated, false) });
}
