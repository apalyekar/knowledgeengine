import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, readAccess } from "@/lib/api/routeGuards";
import { requireAction } from "@/lib/auth/guard";
import { INGEST_COPY } from "@/lib/copy/ingest";
import { sourceReadiness } from "@/lib/studio/data";
import { SHOWCASE_ID } from "@/lib/workspace/workspace";

/** Readiness counts per check across a source's units, for the ingest step list. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { session, wsId } = await readAccess(req);
    // A denial is audited in the visitor's workspace; the shared showcase is never written to.
    requireAction(session, "ingest", wsId === SHOWCASE_ID ? undefined : { wsId });
    const { id } = await ctx.params;
    const readiness = await sourceReadiness(wsId, id);
    if (!readiness) return NextResponse.json({ error: INGEST_COPY.notFound }, { status: 404 });
    return NextResponse.json(readiness);
  } catch (e) {
    return errorResponse(e);
  }
}
