import { scanSite } from "@/lib/scan";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  let body: { url?: string; deep?: boolean };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }
  let url = (body.url ?? "").trim();
  if (!url) return Response.json({ error: "Enter a website address to scan." }, { status: 400 });
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `https://${url}`;

  try {
    const result = await scanSite(url, Boolean(body.deep));
    return Response.json(result);
  } catch (e) {
    const message = e instanceof Error ? e.message : "Scan failed.";
    return Response.json({ error: message }, { status: 422 });
  }
}
