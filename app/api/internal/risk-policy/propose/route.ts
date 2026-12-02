import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, jsonBody, writeSession } from "@/lib/api/routeGuards";
import { proposePolicy, type ProposalInput } from "@/lib/risk/policy";

/**
 * Admin proposes a new risk policy version (spec 7.17a). The showcase is refused first, whatever the role; the
 * role check and its audit happen in proposePolicy. Returns the proposed version, waiting for Legal.
 */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeSession(req);
    const body = await jsonBody(req);
    return NextResponse.json(await proposePolicy(wsId, session, body as ProposalInput));
  } catch (e) {
    return errorResponse(e);
  }
}
