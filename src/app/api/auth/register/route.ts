import { createSession, createUser, serializeClientUser } from "@/db/accounts";
import {
  appendAuthCookies,
  checkAuthRateLimit,
  getAuthStorageInfo,
} from "@/lib/auth";
import { validateEmail, validatePassword } from "@/lib/auth-crypto";
import type { AccountDefaults } from "@/lib/client-types";
import { normalizeGoogleDriveToken } from "@/lib/gdrive";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!checkAuthRateLimit(req, "register", 15, 10 * 60_000)) {
    return Response.json(
      { error: "Too many sign-up attempts. Please wait a few minutes and try again." },
      { status: 429 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  const emailCheck = validateEmail(typeof body.email === "string" ? body.email : "");
  if (!emailCheck.ok) return Response.json({ error: emailCheck.error }, { status: 400 });

  const password = typeof body.password === "string" ? body.password : "";
  const pwCheck = validatePassword(password);
  if (!pwCheck.ok) return Response.json({ error: pwCheck.error }, { status: 400 });

  const displayName = typeof body.displayName === "string" ? body.displayName : "";
  const e2bApiKey = typeof body.e2bApiKey === "string" ? body.e2bApiKey.trim().slice(0, 512) : "";

  let gdriveToken = "";
  if (typeof body.gdriveToken === "string" && body.gdriveToken.trim()) {
    const gd = normalizeGoogleDriveToken(body.gdriveToken);
    if (gd.ok) gdriveToken = gd.tokenJson;
  }

  const defaults =
    body.defaults && typeof body.defaults === "object"
      ? (body.defaults as Partial<AccountDefaults>)
      : undefined;

  const created = await createUser({
    email: emailCheck.email,
    password,
    displayName,
    e2bApiKey: e2bApiKey || undefined,
    gdriveToken: gdriveToken || undefined,
    defaults,
  });

  if (!created.ok) {
    return Response.json({ error: created.error }, { status: created.status });
  }

  const session = await createSession(created.user.id);
  const headers = new Headers({
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  appendAuthCookies(headers, req, created.user, session.token);

  return new Response(
    JSON.stringify({
      user: serializeClientUser(created.user),
      storage: getAuthStorageInfo(),
    }),
    { status: 201, headers },
  );
}
