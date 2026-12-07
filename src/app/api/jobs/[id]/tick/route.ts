import { getJob, getOrRehydrateJob, serializeClientJob } from "@/db/store";
import { canAccessJob, resolveEffectiveCredentials } from "@/lib/auth";
import type { JobFallbackSnapshot } from "@/lib/client-types";
import { friendlyError, isJobTrackedLocally, tickJob } from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Serverless-friendly heartbeat endpoint: works across cold/multi-instance Vercel Lambdas
 * even without Postgres by rehydrating the non-secret fallback snapshot when needed, then
 * connecting directly to the live E2B sandbox via the caller's or account's saved API key.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as {
    apiKey?: string;
    fallbackJob?: Partial<JobFallbackSnapshot> | null;
  };
  const { apiKey, auth } = await resolveEffectiveCredentials(req, body.apiKey);

  const before = await getOrRehydrateJob(id, body.fallbackJob, auth?.user.id ?? null);
  if (!before || !canAccessJob(before, auth)) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  if (apiKey && !isJobTrackedLocally(id)) {
    try {
      await tickJob(id, apiKey);
    } catch (e) {
      return Response.json(
        {
          job: serializeClientJob(before, false),
          tickWarning: friendlyError(e),
        },
        { status: 200 },
      );
    }
  }

  const afterRow = (await getJob(id)) ?? before;
  return Response.json({ job: serializeClientJob(afterRow, isJobTrackedLocally(id)) });
}
