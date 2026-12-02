import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, jsonBody, writeSession } from "@/lib/api/routeGuards";
import { decidePolicy, type PolicyDecisionInput } from "@/lib/risk/policy";

/**
 * Legal approves or rejects a proposed risk policy version (spec 7.17a). The showcase is refused first, whatever
 * the role; the role check and its audit happen in decidePolicy. Returns the decided version.
 */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeSession(req);
    const body = await jsonBody(req);
    return NextResponse.json(await decidePolicy(wsId, session, body as PolicyDecisionInput));
  } catch (e) {
    return errorResponse(e);
  }
}
