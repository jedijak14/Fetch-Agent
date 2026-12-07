import { getJob } from "@/db/store";
import { pauseJob } from "@/lib/runner";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { apiKey?: string };
  const apiKey = (body.apiKey ?? "").trim();
  if (!apiKey) {
    return Response.json({ error: "Enter your E2B API key to pause the sandbox." }, { status: 400 });
  }

  const job = await getJob(id);
  if (!job) return Response.json({ error: "Not found" }, { status: 404 });
  if (!job.sandboxId) {
    return Response.json({ error: "Sandbox has not started yet." }, { status: 409 });
  }
  if (job.status === "paused") {
    return Response.json({ ok: true });
  }

  const result = await pauseJob(id, apiKey);
  if (!result.ok) {
    return Response.json({ error: result.error ?? "Failed to pause sandbox." }, { status: 502 });
  }
  return Response.json({ ok: true });
}
