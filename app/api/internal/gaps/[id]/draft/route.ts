import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, writeAccess } from "@/lib/api/routeGuards";
import { draftFromGap } from "@/lib/gaps/gaps";

export const maxDuration = 120;

/**
 * "Draft an answer" for one unanswered question (spec 7.17a, acceptance 22g): Author, Reviewer or Admin. Drafts a
 * candidate unit from the closest approved sources, or a note when none supports an answer, and links it to the
 * question. A repeat returns the draft already made. The shared showcase is refused.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { session, wsId } = await writeAccess(req, "draftGap");
    const { id } = await ctx.params;
    const { unit, created, kind } = await draftFromGap(wsId, session, id);
    return NextResponse.json(
      { unitId: unit.id, status: unit.status, created, kind },
      { status: created ? 201 : 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}
