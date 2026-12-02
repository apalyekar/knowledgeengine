import { NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/lib/api/routeGuards";
import { requireSession } from "@/lib/auth/guard";
import { loadTourProgress } from "@/lib/tour/progress";
import { getCurrentWorkspace } from "@/lib/workspace/current";

/**
 * The guided tour's progress for the visitor's workspace (spec 7.2), for every signed in persona. It returns
 * only which steps are done, never the audit events behind them.
 */
export async function GET(req: NextRequest) {
  try {
    requireSession(req);
    const { wsId, showcase } = await getCurrentWorkspace();
    const steps = await loadTourProgress(wsId);
    return NextResponse.json({ steps, showcase }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
