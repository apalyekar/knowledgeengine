import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, jsonBody, writeAccess } from "@/lib/api/routeGuards";
import { HttpError } from "@/lib/auth/guard";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { applyDocumentChange } from "@/lib/drift/apply";

export const maxDuration = 300;

/**
 * "Apply document change" (spec 7.13): Author or Admin. Compares the source's newer saved version with its
 * pieces (or, for the sample, ingests the committed next version first), applies drift and returns the alert.
 * A repeat continues an interrupted run or returns the alert already written. The shared showcase is refused.
 */
export async function POST(req: NextRequest) {
  try {
    const { session, wsId } = await writeAccess(req, "simulateDrift");
    const body = await jsonBody(req);
    const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
    if (!sourceId || sourceId.length > 200) throw new HttpError(400, GOVERNANCE_COPY.badRequest);
    const { alert, alreadyApplied } = await applyDocumentChange(wsId, session, sourceId, { signal: req.signal });
    return NextResponse.json(
      {
        alertId: alert.id,
        alreadyApplied,
        affectedUnitIds: alert.affectedUnitIds,
        proposedUnitVersions: alert.proposedUnitVersions,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}
