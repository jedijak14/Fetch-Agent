import { after } from "next/server";
import { getJob } from "@/db/store";
import { parseJsonSafe, type CloudDestination, type JobManifestMeta } from "@/lib/client-types";
import { validateCloudDestination } from "@/lib/dest-validate";
import { isHttpUrl } from "@/lib/rar-utils";
import { friendlyError, handoffJob } from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return Response.json({ error: "Invalid request body." }, { status: 400 });

  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (!apiKey) {
    return Response.json({ error: "Enter your E2B API key to launch a handoff sandbox." }, { status: 400 });
  }

  const job = await getJob(id);
  if (!job) return Response.json({ error: "Not found" }, { status: 404 });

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
      { error: "Provide your S3/R2 or rclone destination to hand off a Cloud Relay task." },
      { status: 400 },
    );
  }

  const urlOverrides: Record<string, string> = {};
  if (body.urlOverrides && typeof body.urlOverrides === "object") {
    for (const [k, v] of Object.entries(body.urlOverrides as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim() && isHttpUrl(v.trim())) {
        urlOverrides[k] = v.trim();
      }
    }
  }

  try {
    const startHandoff = await handoffJob(id, apiKey, {
      password: typeof body.password === "string" ? body.password : "",
      customHeaders: typeof body.customHeaders === "string" ? body.customHeaders : "",
      urlOverrides,
      relayDest,
    });
    after(async () => {
      await startHandoff();
    });
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: friendlyError(e) }, { status: 400 });
  }
}
