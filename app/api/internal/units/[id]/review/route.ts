import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, jsonBody, writeSession } from "@/lib/api/routeGuards";
import { decide, type DecideInput } from "@/lib/governance/reviews";

/**
 * Records a review decision on the unit's current stage. The stage decides which role may act, so the role
 * check (and its audit) happens in decide. Returns the updated unit.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { session, wsId } = await writeSession(req);
    const { id } = await ctx.params;
    const body = await jsonBody(req);
    return NextResponse.json(await decide(wsId, id, session, body as DecideInput));
  } catch (e) {
    return errorResponse(e);
  }
}
