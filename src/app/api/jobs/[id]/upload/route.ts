import { after } from "next/server";
import { getJob } from "@/db/store";
import { validateCloudDestination } from "@/lib/dest-validate";
import { runUpload } from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return Response.json({ error: "Invalid request body." }, { status: 400 });

  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (!apiKey) {
    return Response.json({ error: "Your E2B API key is required to reach the sandbox." }, { status: 400 });
  }

  const job = await getJob(id);
  if (!job) return Response.json({ error: "Not found" }, { status: 404 });
  if (!["ready", "delivered"].includes(job.status) || !job.sandboxId || !job.resultPath) {
    return Response.json({ error: "The final artifact isn't ready to upload yet." }, { status: 409 });
  }
  if (job.deliveryMode === "relay" && job.status === "delivered") {
    return Response.json(
      { error: "All volumes were already relayed directly to your cloud destination." },
      { status: 409 },
    );
  }

  const validated = validateCloudDestination(body, { allowPut: true });
  if (!validated.ok) {
    return Response.json({ error: validated.error }, { status: 400 });
  }

  const sandboxId = job.sandboxId;
  const resultPath = job.resultPath;
  after(async () => {
    await runUpload(id, apiKey, sandboxId, resultPath, validated.dest);
  });
  return Response.json({ ok: true });
}
