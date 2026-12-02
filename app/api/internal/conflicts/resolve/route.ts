import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, jsonBody, writeAccess } from "@/lib/api/routeGuards";
import { resolveConflict, type ResolveConflictInput } from "@/lib/governance/workflow";

/** Legal or Clinical chooses the authoritative unit of a flagged conflict. Returns the unit. */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeAccess(req, "resolveConflict");
    const body = await jsonBody(req);
    return NextResponse.json(await resolveConflict(wsId, session, body as unknown as ResolveConflictInput));
  } catch (e) {
    return errorResponse(e);
  }
}
