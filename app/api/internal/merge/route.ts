import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, jsonBody, writeSession } from "@/lib/api/routeGuards";
import { mergeUnitsReturning, type MergeInput } from "@/lib/governance/merge";

/**
 * Merges a duplicate into a canonical unit. Script merges need Legal, so the role check (and its audit)
 * happens in the merge function once the unit types are known. Returns the canonical unit.
 */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeSession(req);
    const body = await jsonBody(req);
    return NextResponse.json(await mergeUnitsReturning(wsId, session, body as MergeInput));
  } catch (e) {
    return errorResponse(e);
  }
}
