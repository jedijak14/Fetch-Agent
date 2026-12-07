import { serializeClientUser } from "@/db/accounts";
import { getAuthStorageInfo, getRequestAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await getRequestAuth(req);
  return Response.json(
    {
      user: auth ? serializeClientUser(auth.user) : null,
      storage: getAuthStorageInfo(),
    },
    { headers: { "cache-control": "no-store" } },
  );
}
