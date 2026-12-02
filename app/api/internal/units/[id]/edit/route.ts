import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, jsonBody, writeAccess } from "@/lib/api/routeGuards";
import { editUnit, type EditPatch } from "@/lib/governance/workflow";

/** Author edits the working copy, starting a new draft version. Returns the updated unit. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { session, wsId } = await writeAccess(req, "editDraft");
    const { id } = await ctx.params;
    const body = await jsonBody(req);
    return NextResponse.json(await editUnit(wsId, id, session, body as EditPatch));
  } catch (e) {
    return errorResponse(e);
  }
}
