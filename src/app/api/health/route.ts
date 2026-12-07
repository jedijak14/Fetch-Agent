import { checkStorageHealth } from "@/db/store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const status = await checkStorageHealth();
    return Response.json(status);
  } catch (e) {
    return Response.json(
      { ok: false, error: e instanceof Error ? e.message : "Database unavailable" },
      { status: 500 },
    );
  }
}
