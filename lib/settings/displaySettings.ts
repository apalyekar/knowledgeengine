import "server-only";
import { HttpError } from "@/lib/auth/guard";
import { PLATFORM_COPY } from "@/lib/copy/platform";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import { AUDIT_ACTIONS, audit } from "@/lib/governance/audit";
import { assertPersona, ensureCan, nowIso, type Actor } from "@/lib/governance/common";
import { AnswerDisplayInput, normalizeAnswerDisplay, type AnswerDisplaySettings } from "./displayRules";

/** The workspace's answer display settings, with the default for anything missing. One document read. */
export async function getAnswerDisplay(wsId: string): Promise<AnswerDisplaySettings> {
  return normalizeAnswerDisplay(await getStore().get<unknown>(ws(wsId).answerDisplay()));
}

/**
 * Saves whether member chat answers show their source line (Admin only). Each saved change gets the next version
 * number and is audited with the values before and after. Read on every member answer, so it applies at once.
 */
export async function updateAnswerDisplay(wsId: string, actor: Actor, input: unknown): Promise<AnswerDisplaySettings> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "editSettings", { type: "settings", id: "answerDisplay" });
  const parsed = AnswerDisplayInput.safeParse(input);
  if (!parsed.success) throw new HttpError(400, PLATFORM_COPY.answerDisplay.invalid);
  const path = ws(wsId).answerDisplay();
  const result = await getStore().runTransaction(async (tx) => {
    const before = normalizeAnswerDisplay(await tx.get<unknown>(path));
    if (before.showMemberSources === parsed.data.showMemberSources) throw new HttpError(400, PLATFORM_COPY.answerDisplay.noChange);
    const saved: AnswerDisplaySettings = { ...parsed.data, version: before.version + 1, updatedAt: nowIso(), updatedBy: actor.personaId };
    tx.set(path, saved);
    return { before, saved };
  });
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.answer_display_updated,
    targetType: "settings",
    targetId: "answerDisplay",
    before: { version: result.before.version, showMemberSources: result.before.showMemberSources },
    after: { version: result.saved.version, showMemberSources: result.saved.showMemberSources },
  });
  return result.saved;
}
