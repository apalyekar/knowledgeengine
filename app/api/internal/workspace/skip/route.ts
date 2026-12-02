import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, writeSession } from "@/lib/api/routeGuards";
import { skipToPublished } from "@/lib/workspace/seed";

/**
 * "Skip to published", offered on the tour panel to every signed in persona and on the Admin screen. It only
 * reseeds the visitor's own workspace, so no role check beyond a valid session; the showcase is refused.
 */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeSession(req);
    await skipToPublished(wsId, session);
    return NextResponse.json({ ok: true, state: "published" });
  } catch (e) {
    return errorResponse(e);
  }
}
