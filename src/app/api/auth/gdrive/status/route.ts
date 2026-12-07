export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const configured = Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim(),
  );
  const origin = new URL(req.url).origin;
  return Response.json({
    oauthConfigured: configured,
    redirectUri: `${origin}/api/auth/gdrive/callback`,
  });
}
