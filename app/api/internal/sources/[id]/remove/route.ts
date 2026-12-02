import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, writeAccess } from "@/lib/api/routeGuards";
import { removeSource } from "@/lib/governance/sources";

/**
 * Removes a document by retiring its pieces (Legal or Admin). The shared showcase is refused with the standard
 * message. Running it again on a removed document changes nothing and reports that it was already removed.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { session, wsId } = await writeAccess(req, "retireSource");
    const { id } = await ctx.params;
    const result = await removeSource(wsId, { personaId: session.personaId, role: session.role }, id);
    return NextResponse.json({
      alreadyRemoved: result.alreadyRemoved,
      retired: result.retire.length,
      kept: result.keep.length,
      linksRemoved: result.linksRemoved,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
