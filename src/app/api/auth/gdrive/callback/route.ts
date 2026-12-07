export const dynamic = "force-dynamic";

function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

function htmlPopup(scriptBody: string, title: string, message: string, status = 200) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font-family:system-ui,-apple-system,sans-serif;background:#09090b;color:#f4f4f5;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:1.5rem">
  <div style="max-width:26rem;text-align:center">
    <p style="font-size:0.95rem;color:#e4e4e7">${message}</p>
    <p style="font-size:0.8rem;color:#71717a;margin-top:0.5rem">You can close this window.</p>
  </div>
  <script>${scriptBody}</script>
</body>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "set-cookie": "fa_gd_state=; Path=/api/auth/gdrive; HttpOnly; SameSite=Lax; Max-Age=0",
      },
    },
  );
}

export async function GET(req: Request) {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return htmlPopup("", "OAuth unavailable", "Google OAuth is not configured on this server.", 503);
  }

  const reqUrl = new URL(req.url);
  const error = reqUrl.searchParams.get("error");
  if (error) {
    return htmlPopup(
      `try{window.opener&&window.opener.postMessage({type:"fetch-agent-gdrive-error",error:${JSON.stringify(error)}},window.location.origin);}catch{}setTimeout(()=>window.close(),1200);`,
      "Google Drive cancelled",
      "Google sign-in was cancelled.",
      400,
    );
  }

  const code = reqUrl.searchParams.get("code") ?? "";
  const state = reqUrl.searchParams.get("state") ?? "";
  const savedState = parseCookie(req.headers.get("cookie"), "fa_gd_state");
  if (!code || !state || !savedState || state !== savedState) {
    return htmlPopup(
      "",
      "Invalid OAuth state",
      "OAuth verification failed (state mismatch). Close this popup and try signing in again.",
      400,
    );
  }

  const redirectUri = `${reqUrl.origin}/api/auth/gdrive/callback`;
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => "token exchange failed");
    return htmlPopup(
      `try{window.opener&&window.opener.postMessage({type:"fetch-agent-gdrive-error",error:"Token exchange failed"},window.location.origin);}catch{}`,
      "Google Drive error",
      `Could not exchange authorization code (${tokenRes.status}). ${errText.slice(0, 120).replace(/</g, "&lt;")}`,
      502,
    );
  }

  const data = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    token_type?: string;
    expires_in?: number;
  };
  const rcloneToken = {
    access_token: data.access_token ?? "",
    token_type: data.token_type ?? "Bearer",
    ...(data.refresh_token ? { refresh_token: data.refresh_token } : {}),
    expiry: new Date(Date.now() + Math.max(300, (data.expires_in ?? 3600) - 60) * 1000).toISOString(),
  };

  // Pass only the user's session token back to the opener tab on the same origin.
  // Never expose GOOGLE_CLIENT_SECRET to client-side JS; runner.ts injects it server-side if needed.
  const payload = JSON.stringify({
    type: "fetch-agent-gdrive-token",
    tokenJson: JSON.stringify(rcloneToken),
  }).replace(/</g, "\\u003c");

  return htmlPopup(
    `if(window.opener){window.opener.postMessage(${payload},window.location.origin);setTimeout(()=>window.close(),250);}`,
    "Google Drive connected",
    "Google Drive connected! Passing session token back to Fetch-Agent…",
  );
}
