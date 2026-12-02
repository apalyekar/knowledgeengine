import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, jsonBody, writeSession } from "@/lib/api/routeGuards";
import { takeOffline } from "@/lib/governance/offline";

/**
 * Takes a published piece offline, with its other language variant. The role check (the final approval stage on
 * the piece's path, or Admin) and its audit run in takeOffline; the showcase is refused first.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { session, wsId } = await writeSession(req);
    const { id } = await ctx.params;
    const body = await jsonBody(req);
    const result = await takeOffline(wsId, { personaId: session.personaId, role: session.role }, id, typeof body.reason === "string" ? body.reason : "");
    return NextResponse.json(result);
  } catch (e) {
    return errorResponse(e);
  }
}
