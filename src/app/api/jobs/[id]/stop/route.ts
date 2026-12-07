import { getJob } from "@/db/store";
import { stopJob } from "@/lib/runner";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { apiKey?: string };
  const job = await getJob(id);
  if (!job) return Response.json({ error: "Not found" }, { status: 404 });

  if (job.status === "closed" || job.status === "cancelled") {
    return Response.json({ ok: true });
  }
  const final = job.status === "ready" || job.status === "delivered" ? "closed" : "cancelled";
  await stopJob(id, (body.apiKey ?? "").trim(), job.sandboxId, final);
  return Response.json({ ok: true });
}
