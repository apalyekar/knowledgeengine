import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, writeAccess } from "@/lib/api/routeGuards";
import { submitUnit } from "@/lib/governance/workflow";

/** Author submits a unit for review. Returns the updated unit. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { session, wsId } = await writeAccess(req, "submit");
    const { id } = await ctx.params;
    return NextResponse.json(await submitUnit(wsId, id, session));
  } catch (e) {
    return errorResponse(e);
  }
}
