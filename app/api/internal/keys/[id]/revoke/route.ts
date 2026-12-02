import { NextResponse, type NextRequest } from "next/server";
import { revokeKey } from "@/lib/api/keys";
import { errorResponse, writeAccess } from "@/lib/api/routeGuards";

/** Revokes a key; calls with it get 401 at once. Platform Admin only, and turned off in the shared demo. Audited. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { session, wsId } = await writeAccess(req, "manageKeys");
    const { id } = await ctx.params;
    return NextResponse.json({ key: await revokeKey(wsId, session, id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
