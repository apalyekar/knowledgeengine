import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, writeSession } from "@/lib/api/routeGuards";
import { bringOnline } from "@/lib/governance/offline";

/** Brings an offline piece back when its published content is unchanged; otherwise 409 (approve and publish it). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { session, wsId } = await writeSession(req);
    const { id } = await ctx.params;
    const result = await bringOnline(wsId, { personaId: session.personaId, role: session.role }, id);
    return NextResponse.json(result);
  } catch (e) {
    return errorResponse(e);
  }
}
