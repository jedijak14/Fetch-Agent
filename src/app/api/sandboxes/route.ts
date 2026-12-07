import {
  createJob,
  getJob,
  patchJobRecord,
  serializeClientJob,
} from "@/db/store";
import { canAccessJob, resolveEffectiveCredentials } from "@/lib/auth";
import {
  friendlyError,
  inspectAndAttachSandbox,
  listUserSandboxes,
} from "@/lib/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/sandboxes
 *  - { apiKey? }                   -> tests key (or account's saved key) & lists running/paused sandboxes
 *  - { apiKey?, attachSandboxId }  -> connects to an existing E2B sandbox, reads its state & logs,
 *                                     upserts a job record scoped to the user, and returns { job }
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    apiKey?: string;
    attachSandboxId?: string;
  };
  const { apiKey, auth } = await resolveEffectiveCredentials(req, body.apiKey);
  if (!apiKey) {
    return Response.json({ error: "Enter your E2B API key first (or save one to your account)." }, { status: 400 });
  }

  const attachId = (body.attachSandboxId ?? "").trim();
  if (attachId) {
    if (!/^[A-Za-z0-9_-]{6,120}$/.test(attachId)) {
      return Response.json({ error: "That doesn't look like a valid E2B sandbox ID." }, { status: 400 });
    }
    try {
      const snap = await inspectAndAttachSandbox(attachId, apiKey);
      const existing = await getJob(snap.id);
      if (existing && canAccessJob(existing, auth)) {
        await patchJobRecord(snap.id, {
          userId: existing.userId ?? auth?.user.id ?? null,
          sandboxId: snap.sandboxId,
          status: snap.status,
          sourceType: snap.sourceType,
          sourceLabel: snap.sourceLabel,
          resultPath: snap.resultPath,
          resultName: snap.resultName,
          resultSize: snap.resultSize,
          manifestJson: snap.manifest ? JSON.stringify(snap.manifest) : existing.manifestJson,
          progressJson: snap.progress ? JSON.stringify(snap.progress) : existing.progressJson,
          logs: snap.logs,
          error: null,
        });
      } else {
        const recordId = existing ? crypto.randomUUID() : snap.id;
        await createJob({
          id: recordId,
          userId: auth?.user.id ?? null,
          sandboxId: snap.sandboxId,
          status: snap.status,
          sourceType: snap.sourceType,
          sourceLabel: snap.sourceLabel,
          pageUrl: snap.pageUrl,
          client: snap.client,
          endlessMode: snap.endlessMode,
          windowMinutes: snap.windowMinutes,
          cycleCount: 1,
          cycleStartedAt: new Date(),
          deliveryMode: snap.deliveryMode,
          resultPath: snap.resultPath,
          resultName: snap.resultName,
          resultSize: snap.resultSize,
          manifestJson: snap.manifest ? JSON.stringify(snap.manifest) : null,
          progressJson: snap.progress ? JSON.stringify(snap.progress) : null,
          logs: snap.logs,
        });
        snap.id = recordId;
      }
      const row = await getJob(snap.id);
      if (!row) return Response.json({ error: "Failed to store attached sandbox." }, { status: 500 });
      return Response.json({ job: serializeClientJob(row, false) });
    } catch (e) {
      const msg = friendlyError(e);
      const status = /api key|401|unauthor/i.test(msg) ? 401 : 502;
      return Response.json({ error: msg }, { status });
    }
  }

  try {
    const sandboxes = await listUserSandboxes(apiKey);
    return Response.json({ ok: true, sandboxes });
  } catch (e) {
    const msg = friendlyError(e);
    const status = /api key|401|unauthor/i.test(msg) ? 401 : 502;
    return Response.json({ error: msg }, { status });
  }
}
