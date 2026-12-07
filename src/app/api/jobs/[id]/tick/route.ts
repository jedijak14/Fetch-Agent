import { getJob, serializeClientJob } from "@/db/store";
import { friendlyError, isJobTrackedLocally, tickJob } from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Serverless-friendly heartbeat endpoint: when deployed on platforms like Vercel where
 * background promises may freeze after response return, the active browser UI posts
 * periodically with the in-memory apiKey so logs, progress telemetry, and 1-hour
 * pause/resume cycling continue smoothly.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { apiKey?: string };
  const apiKey = (body.apiKey ?? "").trim();

  const before = await getJob(id);
  if (!before) return Response.json({ error: "Not found" }, { status: 404 });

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

  const after = (await getJob(id)) ?? before;
  return Response.json({ job: serializeClientJob(after, isJobTrackedLocally(id)) });
}
