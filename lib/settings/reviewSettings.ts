import "server-only";
import { HttpError } from "@/lib/auth/guard";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { ws } from "@/lib/db/paths";
import { getStore, type Store } from "@/lib/db/store";
import { AUDIT_ACTIONS, audit } from "@/lib/governance/audit";
import { assertPersona, ensureCan, nowIso, type Actor } from "@/lib/governance/common";
import { invalidateRetrievalCache } from "@/lib/retrieval/cache";
import { bumpContentGeneration } from "@/lib/retrieval/generation";
import { normalizeReviewSettings, ReviewRulesInput, rulesOf, type ReviewRules, type ReviewSettings } from "./reviewRules";

/** The workspace's review date rules, with defaults for anything missing or not valid. One document read. */
export async function getReviewSettings(wsId: string, store: Store = getStore()): Promise<ReviewSettings> {
  return normalizeReviewSettings(await store.get<unknown>(ws(wsId).reviewSettings()));
}

/** The fields that differ between two sets of rules, as dotted names (for example `onOverdue.script`). */
function changedFields(a: ReviewRules, b: ReviewRules): string[] {
  const out: string[] = [];
  for (const group of ["periodMonths", "onOverdue"] as const) {
    for (const t of ["article", "task", "script"] as const) if (a[group][t] !== b[group][t]) out.push(`${group}.${t}`);
  }
  if (a.graceDays !== b.graceDays) out.push("graceDays");
  return out;
}

const read = (r: ReviewRules, field: string): unknown => {
  const [group, key] = field.split(".") as [keyof ReviewRules, string?];
  const v = r[group];
  return key && typeof v === "object" ? (v as Record<string, unknown>)[key] : v;
};

/**
 * Saves the review date rules (Admin only). Each saved change gets the next version number and is audited with
 * the values before and after. What answers may use changes with it, so the content generation is bumped: every
 * instance reloads its snapshot at once, and the final serving check reads the rules fresh on every answer.
 */
export async function updateReviewSettings(wsId: string, actor: Actor, input: unknown): Promise<ReviewSettings> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "editSettings", { type: "settings", id: "review" });
  const parsed = ReviewRulesInput.safeParse(input);
  if (!parsed.success) throw new HttpError(400, PLATFORM_COPY.review.invalid);
  const next = parsed.data;
  const store = getStore();
  const path = ws(wsId).reviewSettings();
  const result = await store.runTransaction(async (tx) => {
    const before = normalizeReviewSettings(await tx.get<unknown>(path));
    const changed = changedFields(rulesOf(before), next);
    if (changed.length === 0) throw new HttpError(400, PLATFORM_COPY.review.noChange);
    const saved: ReviewSettings = { ...rulesOf(next), version: before.version + 1, updatedAt: nowIso(), updatedBy: actor.personaId };
    tx.set(path, saved);
    bumpContentGeneration(tx, wsId);
    return { before, saved, changed };
  });
  invalidateRetrievalCache(wsId);
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.review_settings_updated,
    targetType: "settings",
    targetId: "review",
    before: { version: result.before.version, ...Object.fromEntries(result.changed.map((f) => [f, read(result.before, f)])) },
    after: { version: result.saved.version, ...Object.fromEntries(result.changed.map((f) => [f, read(result.saved, f)])) },
  });
  return result.saved;
}
