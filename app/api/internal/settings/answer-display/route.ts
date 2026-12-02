import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, jsonBody, writeAccess } from "@/lib/api/routeGuards";
import { updateAnswerDisplay } from "@/lib/settings/displaySettings";

/**
 * Admin answer display settings (show sources in member chat answers). The showcase is refused with 403, a role
 * without the action gets an audited 403, a body that is not valid gets a 400, and a saved change is versioned and
 * audited with before and after.
 */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeAccess(req, "editSettings");
    const body = await jsonBody(req);
    return NextResponse.json({ answerDisplay: await updateAnswerDisplay(wsId, session, body) });
  } catch (e) {
    return errorResponse(e);
  }
}
