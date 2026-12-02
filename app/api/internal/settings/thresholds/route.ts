import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, jsonBody, writeAccess } from "@/lib/api/routeGuards";
import { updateThresholds } from "@/lib/settings/updateThresholds";

/**
 * Admin thresholds editor (spec 7.18). The showcase is refused with 403, a role without the action gets an
 * audited 403, values outside their bounds get a 400, and a saved change is audited with before and after.
 */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeAccess(req, "editThresholds");
    const body = await jsonBody(req);
    return NextResponse.json({ thresholds: await updateThresholds(wsId, session, body) });
  } catch (e) {
    return errorResponse(e);
  }
}
