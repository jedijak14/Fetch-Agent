import { listUserChats, upsertUserChat } from "@/db/accounts";
import { getRequestAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await getRequestAuth(req);
  if (!auth) {
    return Response.json({ error: "Sign in to load saved chats." }, { status: 401 });
  }
  const chats = await listUserChats(auth.user.id, 80);
  return Response.json({ chats }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  const auth = await getRequestAuth(req);
  if (!auth) {
    return Response.json({ error: "Sign in to save chats." }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  // Optional batch sync when a user logs in with local unsynced chats
  if (Array.isArray(body.sync)) {
    const items = body.sync.slice(0, 30);
    for (const raw of items) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      if (!Array.isArray(r.messages) || r.messages.length === 0) continue;
      await upsertUserChat(auth.user.id, {
        id: typeof r.id === "string" ? r.id : undefined,
        title: typeof r.title === "string" ? r.title : "Saved chat",
        messages: r.messages,
        activeJobId: typeof r.activeJobId === "string" ? r.activeJobId : null,
        preserveExistingTitle: true,
      });
    }
    const chats = await listUserChats(auth.user.id, 80);
    return Response.json({ chats }, { headers: { "cache-control": "no-store" } });
  }

  const messages = Array.isArray(body.messages) ? body.messages : null;
  if (!messages) {
    return Response.json({ error: "messages array is required." }, { status: 400 });
  }

  const chat = await upsertUserChat(auth.user.id, {
    id: typeof body.id === "string" ? body.id : undefined,
    title: typeof body.title === "string" ? body.title : "New fetch task",
    messages,
    activeJobId: typeof body.activeJobId === "string" ? body.activeJobId : null,
    preserveExistingTitle: Boolean(body.preserveExistingTitle),
  });

  return Response.json({ chat }, { headers: { "cache-control": "no-store" } });
}
