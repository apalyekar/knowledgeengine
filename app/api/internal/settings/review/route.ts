import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, jsonBody, writeAccess } from "@/lib/api/routeGuards";
import { updateReviewSettings } from "@/lib/settings/reviewSettings";

/**
 * Admin review date settings. The showcase is refused with 403, a role without the action gets an audited 403,
 * a value outside the choices gets a 400, and a saved change is versioned and audited with before and after.
 */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeAccess(req, "editSettings");
    const body = await jsonBody(req);
    return NextResponse.json({ review: await updateReviewSettings(wsId, session, body) });
  } catch (e) {
    return errorResponse(e);
  }
}
