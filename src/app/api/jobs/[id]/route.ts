import { deleteJobRecord, getJob, serializeClientJob } from "@/db/store";
import { canAccessJob, getRequestAuth } from "@/lib/auth";
import { ACTIVE_STATUSES } from "@/lib/client-types";
import { isJobTrackedLocally } from "@/lib/runner";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return Response.json({ error: "Not found" }, { status: 404 });
  const [job, auth] = await Promise.all([getJob(id), getRequestAuth(req)]);
  if (!job || !canAccessJob(job, auth)) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ job: serializeClientJob(job, isJobTrackedLocally(id)) });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return Response.json({ error: "Not found" }, { status: 404 });
  const [job, auth] = await Promise.all([getJob(id), getRequestAuth(req)]);
  if (!job || !canAccessJob(job, auth)) return Response.json({ error: "Not found" }, { status: 404 });
  if (ACTIVE_STATUSES.includes(job.status)) {
    return Response.json(
      { error: "Stop or pause the active sandbox before removing this session." },
      { status: 409 },
    );
  }
  await deleteJobRecord(id);
  return Response.json({ ok: true });
}
