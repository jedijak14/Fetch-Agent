import { getOrRehydrateJob } from "@/db/store";
import { canAccessJob, resolveEffectiveCredentials } from "@/lib/auth";
import { parseJsonSafe, type JobFallbackSnapshot, type JobProgress } from "@/lib/client-types";
import { connectResilient, friendlyError } from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function page(message: string, status: number) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>Download unavailable</title><body style="font-family:system-ui,-apple-system,sans-serif;background:#09090b;color:#f4f4f5;max-width:32rem;margin:5rem auto;padding:0 1.25rem"><h2 style="font-size:1.125rem;font-weight:600">Couldn&apos;t stream the file</h2><p style="color:#a1a1aa;font-size:0.9rem;line-height:1.5">${message.replace(/</g, "&lt;")}</p><p style="margin-top:1.5rem"><a href="/" style="color:#34d399;text-decoration:none">&larr; Return to Fetch-Agent</a></p></body>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const form = await req.formData().catch(() => null);
  const formKey =
    typeof form?.get("apiKey") === "string" ? (form.get("apiKey") as string).trim() : "";
  const { apiKey, auth } = await resolveEffectiveCredentials(req, formKey);
  if (!apiKey) return page("Your E2B API key is required to connect to the sandbox.", 400);

  const rawFallback = form?.get("fallbackJob");
  const fallback =
    typeof rawFallback === "string"
      ? parseJsonSafe<Partial<JobFallbackSnapshot>>(rawFallback)
      : null;

  const job = await getOrRehydrateJob(id, fallback, auth?.user.id ?? null);
  if (
    !job ||
    !canAccessJob(job, auth) ||
    !job.sandboxId ||
    !job.resultPath ||
    !["ready", "delivered"].includes(job.status)
  ) {
    return page("This artifact is no longer available in the sandbox.", 404);
  }

  const prog = parseJsonSafe<JobProgress>(job.progressJson);
  if (prog?.isFolderResult) {
    return page(
      "This task kept an uncompressed folder (no ZIP). Use S3/R2 or rclone in the agent console to transfer the folder directly.",
      400,
    );
  }
  if (job.deliveryMode === "relay" && job.status === "delivered") {
    return page(
      `This job used Cloud Relay mode — all files were uploaded directly to ${job.deliveredTo ?? "your cloud remote"} and the sandbox was cleaned up.`,
      410,
    );
  }

  try {
    // Automatically wakes a paused sandbox snapshot if it timed out while idle!
    const { sandbox } = await connectResilient(job.sandboxId, apiKey);
    const stream = await sandbox.files.read(job.resultPath, { format: "stream" });
    const name = (job.resultName ?? "download")
      .replace(/[^\x20-\x7e]/g, "_")
      .replace(/["\\]/g, "_");
    const headers: Record<string, string> = {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(job.resultName ?? "download")}`,
      "cache-control": "no-store",
    };
    if (job.resultSize) headers["content-length"] = String(job.resultSize);
    return new Response(stream, { headers });
  } catch (e) {
    return page(friendlyError(e), 502);
  }
}
