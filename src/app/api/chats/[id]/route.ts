import { deleteUserChat, getUserChat, renameUserChat } from "@/db/accounts";
import { getRequestAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await getRequestAuth(req);
  if (!auth) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const chat = await getUserChat(auth.user.id, id);
  if (!chat) return Response.json({ error: "Chat not found" }, { status: 404 });
  return Response.json({ chat }, { headers: { "cache-control": "no-store" } });
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await getRequestAuth(req);
  if (!auth) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { title?: string };
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title) return Response.json({ error: "Title cannot be empty." }, { status: 400 });
  const chat = await renameUserChat(auth.user.id, id, title);
  if (!chat) return Response.json({ error: "Chat not found" }, { status: 404 });
  return Response.json({ chat });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await getRequestAuth(req);
  if (!auth) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  await deleteUserChat(auth.user.id, id);
  return Response.json({ ok: true });
}
