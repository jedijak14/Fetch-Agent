import { deleteSession } from "@/db/accounts";
import {
  appendClearAuthCookies,
  parseCookieHeader,
  SESSION_COOKIE,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const token = parseCookieHeader(req.headers.get("cookie"), SESSION_COOKIE);
  if (token) {
    await deleteSession(token).catch(() => undefined);
  }
  const headers = new Headers({
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  appendClearAuthCookies(headers, req);
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
}
