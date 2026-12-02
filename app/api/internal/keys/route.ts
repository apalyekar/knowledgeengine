import { NextResponse, type NextRequest } from "next/server";
import { createKey, listKeys } from "@/lib/api/keys";
import { errorResponse, jsonBody, readAccess, writeAccess } from "@/lib/api/routeGuards";
import { requireAction } from "@/lib/auth/guard";
import { SHOWCASE_ID } from "@/lib/workspace/workspace";

const NO_STORE = { "Cache-Control": "no-store" };

/** The workspace's API keys for the key manager, without hashes or secrets. Platform Admin only. */
export async function GET(req: NextRequest) {
  try {
    const { session, wsId } = await readAccess(req);
    // A denial is audited in the visitor's workspace; the shared showcase is never written to.
    requireAction(session, "manageKeys", wsId === SHOWCASE_ID ? undefined : { wsId });
    return NextResponse.json({ keys: await listKeys(wsId) }, { headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}

/**
 * Creates a key bound to this workspace and one channel. The secret is in this response only. Platform Admin
 * only, and turned off in the shared demo. Audited.
 */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeAccess(req, "manageKeys");
    const body = await jsonBody(req);
    const created = await createKey(wsId, session, { name: body.name, channel: body.channel, access: body.access });
    return NextResponse.json(created, { status: 201, headers: NO_STORE });
  } catch (e) {
    return errorResponse(e);
  }
}
