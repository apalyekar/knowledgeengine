import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, writeAccess } from "@/lib/api/routeGuards";
import { resetWorkspace } from "@/lib/workspace/seed";

/** Admin "Reset demo": deletes the visitor's workspace data and reseeds the initial state. */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeAccess(req, "resetWorkspace");
    await resetWorkspace(wsId, session);
    return NextResponse.json({ ok: true, state: "initial" });
  } catch (e) {
    return errorResponse(e);
  }
}
