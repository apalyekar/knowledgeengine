import "server-only";
import { HttpError } from "@/lib/auth/guard";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Thresholds } from "@/lib/domain/schemas";
import { AUDIT_ACTIONS, audit } from "@/lib/governance/audit";
import { assertPersona, ensureCan, type Actor } from "@/lib/governance/common";
import { invalidateRetrievalCache } from "@/lib/retrieval/retrieve";
import { THRESHOLD_KEYS, ThresholdsInput, thresholdsProblem } from "./thresholdRules";
import { getSavedThresholds } from "./thresholds";

/**
 * Saves the workspace thresholds after checking every value against its bounds (spec 7.18). Admin only,
 * audited with the values before and after. Clears the retrieval cache so answers use the new values at once.
 */
export async function updateThresholds(wsId: string, actor: Actor, input: unknown): Promise<Thresholds> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "editThresholds", { type: "settings", id: "thresholds" });
  const problem = thresholdsProblem(input);
  if (problem) throw new HttpError(400, problem);
  const next = ThresholdsInput.parse(input);
  const before = await getSavedThresholds(wsId);
  const changed = THRESHOLD_KEYS.filter((k) => before[k] !== next[k]);
  if (changed.length === 0) throw new HttpError(400, PLATFORM_COPY.settings.noChange);
  await getStore().set(ws(wsId).thresholds(), next);
  invalidateRetrievalCache(wsId);
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.thresholds_updated,
    targetType: "settings",
    targetId: "thresholds",
    before: Object.fromEntries(changed.map((k) => [k, before[k]])),
    after: Object.fromEntries(changed.map((k) => [k, next[k]])),
  });
  return next;
}
