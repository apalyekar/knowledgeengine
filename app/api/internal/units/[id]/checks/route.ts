import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, writeAccess } from "@/lib/api/routeGuards";
import { runChecks } from "@/lib/checks";
import { AUDIT_ACTIONS, audit } from "@/lib/governance/audit";
import { loadUnit } from "@/lib/governance/common";

/**
 * Runs the seven readiness checks on a unit's current version (spec 6.1: Author and Admin run checks) and
 * writes an audit event. Returns the saved check run.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { session, wsId } = await writeAccess(req, "ingest");
    const { id } = await ctx.params;
    const unit = await loadUnit(wsId, id);
    const run = await runChecks(wsId, unit);
    await audit(wsId, {
      actorId: session.personaId,
      actorRole: session.role,
      action: AUDIT_ACTIONS.checks_run,
      targetType: "unit",
      targetId: id,
      before: null,
      after: {
        version: unit.version,
        fails: run.results.filter((r) => r.status === "fail").length,
        warns: run.results.filter((r) => r.status === "warn").length,
      },
    });
    return NextResponse.json(run);
  } catch (e) {
    return errorResponse(e);
  }
}
