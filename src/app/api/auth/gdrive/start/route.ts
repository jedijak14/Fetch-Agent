import { randomBytes } from "node:crypto";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return new Response(
      `<!doctype html><meta charset="utf-8"><body style="font-family:system-ui,sans-serif;background:#09090b;color:#f4f4f5;padding:2rem;max-width:30rem;margin:3rem auto"><h2 style="font-size:1.1rem">Google OAuth not configured on server</h2><p style="color:#a1a1aa;font-size:0.9rem;line-height:1.5">Set <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> in your Vercel environment variables to enable 1-click Google Sign-In, or paste a token / Service Account JSON directly in Fetch-Agent.</p></body>`,
      { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }

  const reqUrl = new URL(req.url);
  const redirectUri = `${reqUrl.origin}/api/auth/gdrive/callback`;
  const state = randomBytes(24).toString("hex");

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "https://www.googleapis.com/auth/drive");
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");
  authUrl.searchParams.set("state", state);

  const isHttps = reqUrl.protocol === "https:";
  const cookie = `fa_gd_state=${state}; Path=/api/auth/gdrive; HttpOnly; SameSite=Lax; Max-Age=600${
    isHttps ? "; Secure" : ""
  }`;

  return new Response(null, {
    status: 302,
    headers: {
      location: authUrl.toString(),
      "set-cookie": cookie,
      "cache-control": "no-store",
    },
  });
}
