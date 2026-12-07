import { authenticateUser, createSession, serializeClientUser } from "@/db/accounts";
import {
  appendAuthCookies,
  checkAuthRateLimit,
  getAuthStorageInfo,
} from "@/lib/auth";
import { validateEmail } from "@/lib/auth-crypto";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!checkAuthRateLimit(req, "login", 25, 10 * 60_000)) {
    return Response.json(
      { error: "Too many sign-in attempts. Please wait a few minutes and try again." },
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
  const password = typeof body.password === "string" ? body.password : "";
  if (!emailCheck.ok || !password) {
    return Response.json({ error: "Enter your email and password." }, { status: 400 });
  }

  const user = await authenticateUser(emailCheck.email, password);
  if (!user) {
    const info = getAuthStorageInfo();
    const extra = info.serverlessEphemeral
      ? " (Note: no DATABASE_URL is connected yet, so accounts do not persist across Vercel server restarts after signing out.)"
      : "";
    return Response.json(
      { error: `Invalid email or password.${extra}` },
      { status: 401 },
    );
  }

  const session = await createSession(user.id);
  const headers = new Headers({
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  appendAuthCookies(headers, req, user, session.token);

  return new Response(
    JSON.stringify({
      user: serializeClientUser(user),
      storage: getAuthStorageInfo(),
    }),
    { status: 200, headers },
  );
}
