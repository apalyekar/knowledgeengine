import { NextResponse, type NextRequest } from "next/server";
import { errorResponse, writeAccess } from "@/lib/api/routeGuards";
import { publishUnit } from "@/lib/governance/workflow";

/**
 * Publishes an approved unit. Returns the updated unit. An optional `confirmSourceChange: true` records the final
 * approver's confirmation that this version reflects a pending document change (spec 7.13).
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { session, wsId } = await writeAccess(req, "publish");
    const { id } = await ctx.params;
    const body = (await req.json().catch(() => null)) as { confirmSourceChange?: unknown } | null;
    const confirmSourceChange = body !== null && typeof body === "object" && body.confirmSourceChange === true;
    return NextResponse.json(await publishUnit(wsId, id, session, { confirmSourceChange }));
  } catch (e) {
    return errorResponse(e);
  }
}
