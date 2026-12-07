import { after } from "next/server";
import { getJob } from "@/db/store";
import { parseJsonSafe, type CloudDestination, type JobManifestMeta } from "@/lib/client-types";
import { validateCloudDestination } from "@/lib/dest-validate";
import { isHttpUrl } from "@/lib/rar-utils";
import { friendlyError, resumeJob } from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return Response.json({ error: "Invalid request body." }, { status: 400 });

  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (!apiKey) {
    return Response.json({ error: "Enter your E2B API key to wake the paused sandbox." }, { status: 400 });
  }

  const job = await getJob(id);
  if (!job) return Response.json({ error: "Not found" }, { status: 404 });
  if (!job.sandboxId) {
    return Response.json({ error: "No sandbox snapshot exists for this job." }, { status: 409 });
  }
  if (["cancelled", "closed"].includes(job.status)) {
    return Response.json(
      { error: "This sandbox was permanently destroyed. Use Handoff to start remaining volumes in a fresh sandbox." },
      { status: 409 },
    );
  }

  // Optional patched URLs for expired/failed RAR volumes
  const urlOverrides: Record<string, string> = {};
  if (body.urlOverrides && typeof body.urlOverrides === "object") {
    for (const [k, v] of Object.entries(body.urlOverrides as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) {
        if (!isHttpUrl(v.trim())) {
          return Response.json({ error: `Replacement URL for ${k} must be http(s).` }, { status: 400 });
        }
        urlOverrides[k] = v.trim();
      }
    }
  }

  const manifest = parseJsonSafe<JobManifestMeta>(job.manifestJson);
  let relayDest: CloudDestination | null = null;
  if (body.relayDest && typeof body.relayDest === "object") {
    const validated = validateCloudDestination(body.relayDest as Record<string, unknown>, {
      allowPut: false,
    });
    if (!validated.ok) return Response.json({ error: validated.error }, { status: 400 });
    relayDest = validated.dest;
  } else if (manifest?.deliveryMode === "relay") {
    return Response.json(
      { error: "Re-enter your S3/R2 or rclone credentials to resume Cloud Relay (credentials are never stored on disk)." },
      { status: 400 },
    );
  }

  try {
    const resumeOpts = {
      password: typeof body.password === "string" ? body.password : "",
      customHeaders: typeof body.customHeaders === "string" ? body.customHeaders : "",
      urlOverrides,
      relayDest,
      retryFailedOnly: Boolean(body.retryFailedOnly),
    };
    after(async () => {
      await resumeJob(id, apiKey, resumeOpts);
    });
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: friendlyError(e) }, { status: 502 });
  }
}
