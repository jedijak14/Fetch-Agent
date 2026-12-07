import {
  deleteUserAccount,
  serializeClientUser,
  updateUserPassword,
  updateUserProfile,
} from "@/db/accounts";
import { deleteJobsByUser } from "@/db/store";
import {
  appendAuthCookies,
  appendClearAuthCookies,
  getAuthStorageInfo,
  getRequestAuth,
} from "@/lib/auth";
import { validatePassword, verifyPassword } from "@/lib/auth-crypto";
import type { AccountDefaults } from "@/lib/client-types";
import { normalizeGoogleDriveToken } from "@/lib/gdrive";

export const dynamic = "force-dynamic";

export async function PATCH(req: Request) {
  const auth = await getRequestAuth(req);
  if (!auth) {
    return Response.json({ error: "Sign in to update your account." }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  // Optional password change
  if (body.newPassword !== undefined) {
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const pwCheck = validatePassword(newPassword);
    if (!pwCheck.ok) return Response.json({ error: pwCheck.error }, { status: 400 });
    const res = await updateUserPassword(auth.user.id, currentPassword, newPassword);
    if (!res.ok) return Response.json({ error: res.error }, { status: 400 });
  }

  const patch: {
    displayName?: string;
    defaults?: Partial<AccountDefaults>;
    e2bApiKey?: string | null;
    gdriveToken?: string | null;
  } = {};

  if (typeof body.displayName === "string") {
    const trimmed = body.displayName.trim();
    if (!trimmed) {
      return Response.json({ error: "Display name cannot be empty." }, { status: 400 });
    }
    patch.displayName = trimmed;
  }

  if (body.defaults && typeof body.defaults === "object") {
    patch.defaults = body.defaults as Partial<AccountDefaults>;
  }

  if ("e2bApiKey" in body) {
    if (body.e2bApiKey === null || body.e2bApiKey === "") {
      patch.e2bApiKey = null;
    } else if (typeof body.e2bApiKey === "string") {
      const k = body.e2bApiKey.trim();
      if (k.length < 8 || k.length > 512) {
        return Response.json({ error: "That doesn't look like a valid E2B API key." }, { status: 400 });
      }
      patch.e2bApiKey = k;
    }
  }

  if ("gdriveToken" in body) {
    if (body.gdriveToken === null || body.gdriveToken === "") {
      patch.gdriveToken = null;
    } else if (typeof body.gdriveToken === "string") {
      const checked = normalizeGoogleDriveToken(body.gdriveToken);
      if (!checked.ok) {
        return Response.json({ error: checked.error }, { status: 400 });
      }
      patch.gdriveToken = checked.tokenJson;
    }
  }

  const updated =
    Object.keys(patch).length > 0
      ? await updateUserProfile(auth.user.id, patch)
      : auth.user;

  if (!updated) {
    return Response.json({ error: "Account not found." }, { status: 404 });
  }

  const headers = new Headers({
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  // Refresh encrypted vault cookie when running on ephemeral serverless without Postgres
  appendAuthCookies(headers, req, updated);

  return new Response(
    JSON.stringify({
      user: serializeClientUser(updated),
      storage: getAuthStorageInfo(),
    }),
    { status: 200, headers },
  );
}

export async function DELETE(req: Request) {
  const auth = await getRequestAuth(req);
  if (!auth) {
    return Response.json({ error: "Sign in first." }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as { password?: string };
  if (auth.user.passwordHash !== "vault-only") {
    const password = typeof body.password === "string" ? body.password : "";
    if (!password || !verifyPassword(password, auth.user.passwordHash)) {
      return Response.json({ error: "Enter your current password to delete your account." }, { status: 400 });
    }
  }

  await deleteJobsByUser(auth.user.id);
  await deleteUserAccount(auth.user.id);

  const headers = new Headers({
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  appendClearAuthCookies(headers, req);
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
}
