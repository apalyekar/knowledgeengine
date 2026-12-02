import { z } from "zod";
import { invalidateRetrievalCache } from "@/lib/retrieval/cache";
import { bumpContentGeneration } from "@/lib/retrieval/generation";
import { getAi } from "@/lib/ai/ai";
import { HttpError } from "@/lib/auth/guard";
import { checkRunId, hasFailing, runChecks, type DuplicateEvidence } from "@/lib/checks";
import { unitText } from "@/lib/checks/text";
import { GOVERNANCE_COPY } from "@/lib/copy/governance";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import { UnitBody, type CheckRun, type Review, type Unit, type UnitVersion } from "@/lib/domain/schemas";
import { needsSourceChangeConfirmation, reviewDatePassed } from "@/lib/drift/serving";
import { businessDateOf, businessToday, endOfBusinessDay, toCalendarDate } from "@/lib/settings/businessDate";
import { hashVerbatim } from "@/lib/guardrails/verbatim";
import { MAX_UNIT_TITLE_CHARS } from "@/lib/studio/limits";
import { AUDIT_ACTIONS, audit } from "./audit";
import {
  assertPersona,
  auditRole,
  contentHashOf,
  ensureCan,
  governedTransaction,
  loadUnit,
  nowIso,
  type Actor,
  type UnitWithId,
} from "./common";
import { STAGE_ACTION, allApproved, readReviews, requiredStages, reviewId } from "./reviews";

export type { Actor } from "./common";

const SUBMITTABLE = new Set<Unit["status"]>(["draft", "changes_requested"]);
const MAX_BODY_CHARS = 100_000;
/** A review date further out than this is refused: review dates are months ahead, not years. */
const MAX_REVIEW_MS = 3 * 365 * 86_400_000;
/** An expiry date further out than this is refused. */
const MAX_EXPIRY_MS = 5 * 365 * 86_400_000;

const unitTarget = (id: string) => ({ type: "unit", id });

/** True when the stored unit still matches the copy an action was prepared from. */
const unchanged = (a: Unit, b: Unit) => a.version === b.version && a.updatedAt === b.updatedAt;

/**
 * Author submits a draft (or a unit with requested changes). Checks run first and any failing check refuses
 * with 409. Creates a pending review for each required stage of this version; a stage already approved for
 * this same version keeps its approval.
 */
export async function submitUnit(wsId: string, unitId: string, actor: Actor): Promise<UnitWithId> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "submit", unitTarget(unitId));
  const unit = await loadUnit(wsId, unitId);
  if (!SUBMITTABLE.has(unit.status)) throw new HttpError(409, GOVERNANCE_COPY.notSubmittable);
  const run = await runChecks(wsId, unit);
  if (hasFailing(run)) throw new HttpError(409, GOVERNANCE_COPY.failingChecks);

  const p = ws(wsId);
  const updated = await governedTransaction(wsId, actor, unitTarget(unitId), async (tx) => {
    const cur = await tx.get<Unit>(p.unit(unitId));
    if (!cur) throw new HttpError(404, GOVERNANCE_COPY.notFound);
    if (!unchanged(cur, unit)) throw new HttpError(409, GOVERNANCE_COPY.changed);
    if (!SUBMITTABLE.has(cur.status)) throw new HttpError(409, GOVERNANCE_COPY.notSubmittable);
    const stages = requiredStages(cur);
    const reviews = await readReviews(tx, wsId, unitId, cur.version, stages);
    for (const stage of stages) {
      if (reviews[stage]?.decision === "approved") continue;
      const pending: Review = {
        unitId,
        version: cur.version,
        stage,
        requestedBy: actor.personaId,
        decidedBy: null,
        decision: null,
        comment: "",
        attestation: false,
        decidedAt: null,
      };
      tx.set(p.review(reviewId(unitId, cur.version, stage)), pending);
    }
    const patch = { status: "in_review" as const, updatedAt: nowIso() };
    tx.update(p.unit(unitId), patch);
    return { ...cur, ...patch, id: unitId };
  });

  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.unit_submitted,
    targetType: "unit",
    targetId: unitId,
    before: { status: unit.status },
    after: { status: updated.status, version: updated.version },
  });
  return updated;
}

/** Stored record of a resolved conflict of authority between two units. */
export type ConflictRecord = {
  unitIds: [string, string];
  /** Unit versions the resolution was made on. It applies only while both still match. */
  versions: Record<string, number>;
  authoritativeUnitId: string;
  rationale: string;
  resolvedBy: string;
  resolvedAt: string;
};

export const conflictId = (a: string, b: string) => [a, b].sort().join("__");

function parseEvidence(evidence: string | undefined): DuplicateEvidence | null {
  if (!evidence) return null;
  try {
    const ev = JSON.parse(evidence) as Partial<DuplicateEvidence>;
    return typeof ev.otherUnitId === "string" && ev.difference ? (ev as DuplicateEvidence) : null;
  } catch {
    return null;
  }
}

/** The duplicate check evidence (duplicate or near duplicate) saved for a unit version, if any. */
export async function duplicateEvidence(wsId: string, unitId: string, version: number): Promise<DuplicateEvidence | null> {
  const run = await getStore().get<CheckRun>(ws(wsId).check(checkRunId(unitId, version)));
  return parseEvidence(run?.results.find((r) => r.check === "duplicates")?.evidence);
}

/** The duplicate check evidence of a unit version, when it reports conflicting facts. */
async function conflictEvidence(wsId: string, unitId: string, version: number): Promise<DuplicateEvidence | null> {
  const ev = await duplicateEvidence(wsId, unitId, version);
  return ev?.difference === "conflicting_facts" ? ev : null;
}

/**
 * The resolution of a conflict between two units, if one was made on their current versions. An edit to
 * either unit makes an earlier resolution stop counting.
 */
export async function currentResolution(
  wsId: string,
  a: Pick<UnitWithId, "id" | "version">,
  b: Pick<UnitWithId, "id" | "version">,
): Promise<ConflictRecord | null> {
  const record = await getStore().get<ConflictRecord>(ws(wsId).conflict(conflictId(a.id, b.id)));
  if (!record || record.versions?.[a.id] !== a.version || record.versions?.[b.id] !== b.version) return null;
  return record;
}

/**
 * Spec 7.6: a conflicting near duplicate blocks publishing until Legal or Clinical chooses the authoritative
 * unit. The chosen unit may then publish; the other must be updated to match first. A conflict with a unit
 * that is gone or retired no longer blocks.
 */
async function conflictBlock(wsId: string, unit: UnitWithId): Promise<string | null> {
  const store = getStore();
  const hasRun = await store.get<CheckRun>(ws(wsId).check(checkRunId(unit.id, unit.version)));
  if (!hasRun) await runChecks(wsId, unit);
  const ev = await conflictEvidence(wsId, unit.id, unit.version);
  if (!ev) return null;
  const other = await store.get<Unit>(ws(wsId).unit(ev.otherUnitId));
  if (!other || other.status === "retired") return null;
  const record = await currentResolution(wsId, unit, { id: ev.otherUnitId, version: other.version });
  if (!record) return GOVERNANCE_COPY.conflict;
  return record.authoritativeUnitId === unit.id ? null : GOVERNANCE_COPY.conflictOtherChosen;
}

export type PublishOptions = {
  /**
   * The final approver confirms this version reflects a pending document change (spec 7.13). Needed to clear the
   * stale flag when the version is not the drift proposal or a later version.
   */
  confirmSourceChange?: boolean;
};

/**
 * Copies the approved working copy into `published` with its own search text and embedding, makes it
 * retrievable, and snapshots the version. Requires every stage approved for the current version and no
 * unresolved conflict. Spec 7.8: the final approver publishes, so the actor needs the role of the unit's last
 * required stage (Reviewer, Clinical or Legal).
 *
 * Serving state (spec 7.13): the unit goes live unless a document change is still pending or its review date
 * has passed. A pending change is settled by publishing the drift proposal (or a later version), or by the final
 * approver's audited confirmation; otherwise the new version is published and the unit stays stale.
 */
export async function publishUnit(wsId: string, unitId: string, actor: Actor, opts: PublishOptions = {}): Promise<UnitWithId> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "publish", unitTarget(unitId));
  const unit = await loadUnit(wsId, unitId);
  const store = getStore();
  const stages = requiredStages(unit);
  await ensureCan(wsId, actor, STAGE_ACTION[stages[stages.length - 1]], unitTarget(unitId));
  if (unit.status === "retired") throw new HttpError(409, GOVERNANCE_COPY.retired);
  if (unit.published?.version === unit.version) throw new HttpError(409, GOVERNANCE_COPY.alreadyPublished);
  if (unit.status !== "approved" || !allApproved(stages, await readReviews(store, wsId, unitId, unit.version, stages))) {
    throw new HttpError(409, GOVERNANCE_COPY.notApproved);
  }
  const blocked = await conflictBlock(wsId, unit);
  if (blocked) throw new HttpError(409, blocked);

  let approvedTextHash: string | undefined;
  if (unit.body.type === "script") {
    approvedTextHash = hashVerbatim(unit.body.lines.map((l) => l.text));
    if (unit.body.approvedTextHash !== approvedTextHash) throw new HttpError(409, GOVERNANCE_COPY.hashMismatch);
  }
  const searchText = unitText(unit);
  const [embedding] = await getAi().embed([searchText], wsId);
  const variantIds = (await store.list<Unit>(ws(wsId).units(), [["variantGroupId", "==", unit.variantGroupId]]))
    .filter((v) => v.id !== unitId && v.status !== "retired" && v.published !== null)
    .map((v) => v.id);

  const p = ws(wsId);
  const outcome = await governedTransaction(wsId, actor, unitTarget(unitId), async (tx) => {
    const cur = await tx.get<Unit>(p.unit(unitId));
    if (!cur) throw new HttpError(404, GOVERNANCE_COPY.notFound);
    const reviews = await readReviews(tx, wsId, unitId, cur.version, stages);
    const snap = await tx.get<UnitVersion>(p.unitVersion(unitId, cur.version));
    const variants: [string, Unit | null][] = [];
    for (const id of variantIds) variants.push([id, await tx.get<Unit>(p.unit(id))]);
    if (!unchanged(cur, unit)) throw new HttpError(409, GOVERNANCE_COPY.changed);
    if (cur.published?.version === cur.version) throw new HttpError(409, GOVERNANCE_COPY.alreadyPublished);
    if (cur.status !== "approved" || !allApproved(stages, reviews)) throw new HttpError(409, GOVERNANCE_COPY.notApproved);

    const at = nowIso();
    const needsConfirm = needsSourceChangeConfirmation(cur);
    const confirmed = needsConfirm && opts.confirmSourceChange === true;
    const settled = !needsConfirm || confirmed;
    const servingState = settled && !reviewDatePassed(cur) ? ("live" as const) : ("stale" as const);
    const published: NonNullable<Unit["published"]> = {
      version: cur.version,
      title: cur.title,
      summary: cur.summary,
      body: cur.body,
      searchText,
      embedding,
      ...(approvedTextHash ? { approvedTextHash } : {}),
      publishedAt: at,
      publishedBy: actor.personaId,
      // The dates this version is approved with: a renewed review date takes effect from here.
      reviewBy: cur.reviewBy,
      expiresAt: cur.expiresAt ?? null,
    };
    const patch = {
      published,
      retrievable: true,
      servingState,
      // A settled change no longer applies; an unsettled one waits for a later publish.
      sourceChange: settled ? null : (cur.sourceChange ?? null),
      // An approved and published new version is the way back for a piece taken offline (decision log).
      offline: null,
      // The serving rules apply afresh to the newly approved dates (decision log 2026-12-01).
      reviewOffline: null,
      status: "approved" as const,
      updatedAt: at,
    };
    const version: UnitVersion = {
      version: cur.version,
      type: cur.type,
      title: cur.title,
      summary: cur.summary,
      body: cur.body,
      contentHash: cur.contentHash,
      status: "approved",
      changeSummary: snap?.changeSummary || GOVERNANCE_COPY.published,
      createdAt: snap?.createdAt ?? at,
      ...(snap?.createdBy ? { createdBy: snap.createdBy } : {}),
      ...(snap?.origin ? { origin: snap.origin } : {}),
    };
    tx.update(p.unit(unitId), patch);
    tx.set(p.unitVersion(unitId, cur.version), version);
    // The approved dates apply to the language variants too, so the group renews or stops together (decision log).
    for (const [id, v] of variants) {
      if (!v?.published || v.status === "retired") continue;
      tx.update(p.unit(id), {
        reviewBy: cur.reviewBy,
        expiresAt: cur.expiresAt ?? null,
        published: { ...v.published, reviewBy: cur.reviewBy, expiresAt: cur.expiresAt ?? null },
      });
    }
    bumpContentGeneration(tx, wsId);
    return { unit: { ...cur, ...patch, id: unitId } as UnitWithId, confirmed, sourceChange: cur.sourceChange ?? null };
  });
  const updated = outcome.unit;

  invalidateRetrievalCache(wsId);
  if (outcome.confirmed) {
    await audit(wsId, {
      actorId: actor.personaId,
      actorRole: auditRole(actor, STAGE_ACTION[stages[stages.length - 1]]),
      action: AUDIT_ACTIONS.source_change_confirmed,
      targetType: "unit",
      targetId: unitId,
      before: { servingState: unit.servingState, alertId: outcome.sourceChange?.alertId ?? null },
      after: { publishedVersion: updated.version, servingState: updated.servingState },
    });
  }
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: auditRole(actor, STAGE_ACTION[stages[stages.length - 1]]),
    action: AUDIT_ACTIONS.unit_published,
    targetType: "unit",
    targetId: unitId,
    before: { publishedVersion: unit.published?.version ?? null, servingState: unit.servingState },
    after: { publishedVersion: updated.version, servingState: updated.servingState, ...(unit.offline ? { backOnline: true } : {}) },
  });
  return updated;
}

const EditPatch = z
  .object({
    title: z.string().trim().min(1).max(MAX_UNIT_TITLE_CHARS).optional(),
    summary: z.string().trim().max(2000).optional(),
    body: UnitBody.optional(),
    /** Intent tags from the workspace taxonomy: the Author keeps, removes or adds AI suggestions (spec 7.7). */
    intentIds: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
    /** Next review date (spec 7.13 expiry): an ISO date, or date and time, in the future. */
    reviewBy: z.string().trim().max(40).optional(),
    /** Expiry date: a hard stop on serving once passed, after the review date. Null clears it. */
    expiresAt: z.string().trim().max(40).nullable().optional(),
    changeSummary: z.string().trim().max(500).optional(),
  })
  .strict();
export type EditPatch = z.input<typeof EditPatch>;

/**
 * Author edits the working copy. Always starts a new version in `draft`, so approvals of the old version
 * stop counting; its pending reviews are removed and decided ones stay as history. Reruns the checks.
 * Never touches `published`, so channels keep serving the last published version.
 */
export async function editUnit(wsId: string, unitId: string, actor: Actor, patch: EditPatch): Promise<UnitWithId> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "editDraft", unitTarget(unitId));
  if (typeof patch?.title === "string" && patch.title.trim().length > MAX_UNIT_TITLE_CHARS) {
    throw new HttpError(400, GOVERNANCE_COPY.titleTooLong(MAX_UNIT_TITLE_CHARS));
  }
  const parsed = EditPatch.safeParse(patch);
  if (!parsed.success) throw new HttpError(400, GOVERNANCE_COPY.invalidEdit);
  const edit = parsed.data;
  if (
    edit.title === undefined &&
    edit.summary === undefined &&
    edit.body === undefined &&
    edit.intentIds === undefined &&
    edit.reviewBy === undefined &&
    edit.expiresAt === undefined
  ) {
    throw new HttpError(400, GOVERNANCE_COPY.emptyEdit);
  }
  // Review and expiry dates are calendar dates in the business time zone: today or later there, stored as the end
  // of that day (decision log 2026-12-01).
  const today = businessToday();
  let reviewBy: string | undefined;
  if (edit.reviewBy !== undefined) {
    const day = toCalendarDate(edit.reviewBy);
    if (!day || day < today || day > businessDateOf(Date.now() + MAX_REVIEW_MS)) throw new HttpError(400, GOVERNANCE_COPY.reviewByInvalid);
    reviewBy = endOfBusinessDay(day);
  }
  let expiresAt: string | null | undefined;
  if (edit.expiresAt === null || edit.expiresAt === "") expiresAt = null;
  else if (edit.expiresAt !== undefined) {
    const day = toCalendarDate(edit.expiresAt);
    if (!day || day < today || day > businessDateOf(Date.now() + MAX_EXPIRY_MS)) throw new HttpError(400, GOVERNANCE_COPY.expiresAtInvalid);
    expiresAt = endOfBusinessDay(day);
  }
  const datesChanged = reviewBy !== undefined || expiresAt !== undefined;
  const intentIds = edit.intentIds ? [...new Set(edit.intentIds)] : undefined;
  if (intentIds) {
    const known = await Promise.all(intentIds.map((id) => getStore().get(ws(wsId).intent(id))));
    if (known.some((doc) => doc === null)) throw new HttpError(400, GOVERNANCE_COPY.unknownIntent);
  }
  const unit = await loadUnit(wsId, unitId);
  if (unit.status === "retired") throw new HttpError(409, GOVERNANCE_COPY.retired);
  if (edit.body && edit.body.type !== unit.type) throw new HttpError(400, GOVERNANCE_COPY.bodyType);
  if (edit.body && JSON.stringify(edit.body).length > MAX_BODY_CHARS) throw new HttpError(400, GOVERNANCE_COPY.invalidEdit);
  const nextReview = reviewBy ?? unit.reviewBy;
  const nextExpiry = expiresAt === undefined ? unit.expiresAt : expiresAt;
  if ((reviewBy || expiresAt) && nextExpiry && Date.parse(nextReview) >= Date.parse(nextExpiry)) {
    throw new HttpError(400, expiresAt ? GOVERNANCE_COPY.expiresAtBeforeReview : GOVERNANCE_COPY.reviewByAfterExpiry);
  }

  // Dates belong to the content in every language: they are copied to the unit's language variants (decision log).
  const variantIds = datesChanged
    ? (await getStore().list<Unit>(ws(wsId).units(), [["variantGroupId", "==", unit.variantGroupId]]))
        .filter((v) => v.id !== unitId && v.status !== "retired")
        .map((v) => v.id)
    : [];

  let body = edit.body ?? unit.body;
  // The approved verbatim hash belongs to a Legal approval, never to an edit.
  if (body.type === "script") body = { ...body, approvedTextHash: "" };
  const content = { title: edit.title ?? unit.title, summary: edit.summary ?? unit.summary, body };
  const [draftEmbedding] = await getAi().embed([unitText(content)], wsId);

  const p = ws(wsId);
  const updated = await governedTransaction(wsId, actor, unitTarget(unitId), async (tx) => {
    const cur = await tx.get<Unit>(p.unit(unitId));
    if (!cur) throw new HttpError(404, GOVERNANCE_COPY.notFound);
    const oldStages = requiredStages(cur);
    const oldReviews = await readReviews(tx, wsId, unitId, cur.version, oldStages);
    const oldSnap = await tx.get<UnitVersion>(p.unitVersion(unitId, cur.version));
    const variants: [string, Unit | null][] = [];
    for (const id of variantIds) variants.push([id, await tx.get<Unit>(p.unit(id))]);
    if (!unchanged(cur, unit)) throw new HttpError(409, GOVERNANCE_COPY.changed);
    if (cur.status === "retired") throw new HttpError(409, GOVERNANCE_COPY.retired);

    if (datesChanged) {
      const nextDates = { reviewBy: reviewBy ?? cur.reviewBy, expiresAt: expiresAt === undefined ? (cur.expiresAt ?? null) : expiresAt };
      for (const [id, v] of variants) {
        if (!v || v.status === "retired") continue;
        tx.update(p.unit(id), {
          ...nextDates,
          // As for the unit itself: a copy published before dates were recorded keeps the dates it was approved with.
          ...(v.published && v.published.reviewBy === undefined ? { published: { ...v.published, reviewBy: v.reviewBy, expiresAt: v.expiresAt ?? null } } : {}),
        });
      }
      // An earlier date can stop serving at once, so every instance reloads what answers may use.
      bumpContentGeneration(tx, wsId);
    }

    const at = nowIso();
    const version = cur.version + 1;
    const contentHash = contentHashOf(content);
    if (!oldSnap) {
      const old: UnitVersion = {
        version: cur.version,
        type: cur.type,
        title: cur.title,
        summary: cur.summary,
        body: cur.body,
        contentHash: cur.contentHash,
        status: cur.status,
        changeSummary: "",
        createdAt: cur.updatedAt,
      };
      tx.set(p.unitVersion(unitId, cur.version), old);
    }
    const snap: UnitVersion = {
      version,
      type: cur.type,
      ...content,
      contentHash,
      status: "draft",
      changeSummary: edit.changeSummary ?? "",
      createdAt: at,
      createdBy: actor.personaId,
    };
    tx.set(p.unitVersion(unitId, version), snap);
    for (const stage of oldStages) {
      if (oldReviews[stage] && oldReviews[stage].decision === null) {
        tx.delete(p.review(reviewId(unitId, cur.version, stage)));
      }
    }
    const unitPatch = {
      ...content,
      ...(intentIds ? { intentIds } : {}),
      ...(reviewBy ? { reviewBy } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      // A copy published before dates were recorded keeps the dates it was approved with, so a later date waits
      // for approval like any renewal, while an earlier one applies at once (decision log 2026-12-01).
      ...((reviewBy || expiresAt !== undefined) && cur.published && cur.published.reviewBy === undefined
        ? { published: { ...cur.published, reviewBy: cur.reviewBy, expiresAt: cur.expiresAt ?? null } }
        : {}),
      // A person editing an AI proposed update makes the working copy their own (the version history keeps the origin).
      ...(cur.origin === "ai_proposed_update" ? { origin: "human_authored" as const } : {}),
      version,
      status: "draft" as const,
      contentHash,
      draftEmbedding,
      updatedAt: at,
    };
    tx.update(p.unit(unitId), unitPatch);
    return { ...cur, ...unitPatch, id: unitId };
  });

  if (datesChanged) invalidateRetrievalCache(wsId);
  // Audit first: the edit is committed, so a failure in the checks below must not leave it unaudited.
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.unit_edited,
    targetType: "unit",
    targetId: unitId,
    before: {
      version: unit.version,
      status: unit.status,
      ...(intentIds ? { intentIds: unit.intentIds } : {}),
      ...(reviewBy ? { reviewBy: unit.reviewBy } : {}),
      ...(expiresAt !== undefined ? { expiresAt: unit.expiresAt } : {}),
    },
    after: {
      version: updated.version,
      status: updated.status,
      ...(intentIds ? { intentIds } : {}),
      ...(reviewBy ? { reviewBy } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(datesChanged && variantIds.length ? { datesAlsoOn: variantIds } : {}),
      ...(edit.changeSummary ? { changeSummary: edit.changeSummary } : {}),
    },
  });
  await runChecks(wsId, updated);
  return updated;
}

export type ResolveConflictInput = {
  unitId: string;
  otherUnitId: string;
  authoritativeUnitId: string;
  rationale: string;
};

const ResolveInput = z.object({
  unitId: z.string().min(1).max(200),
  otherUnitId: z.string().min(1).max(200),
  authoritativeUnitId: z.string().min(1).max(200),
  rationale: z.string().max(1000),
});

/**
 * Legal or Clinical chooses which of two conflicting units holds the authoritative facts. Only a conflict
 * the duplicate check flagged on either unit's current version can be resolved.
 */
export async function resolveConflict(wsId: string, actor: Actor, input: ResolveConflictInput): Promise<UnitWithId> {
  assertPersona(actor);
  const parsed = ResolveInput.safeParse(input);
  if (!parsed.success) throw new HttpError(400, GOVERNANCE_COPY.badRequest);
  const { unitId, otherUnitId, authoritativeUnitId } = parsed.data;
  await ensureCan(wsId, actor, "resolveConflict", unitTarget(unitId));
  if (unitId === otherUnitId || ![unitId, otherUnitId].includes(authoritativeUnitId)) {
    throw new HttpError(400, GOVERNANCE_COPY.conflictChoice);
  }
  const rationale = parsed.data.rationale.trim();
  if (!rationale) throw new HttpError(400, GOVERNANCE_COPY.conflictRationale);

  const [a, b] = await Promise.all([loadUnit(wsId, unitId), loadUnit(wsId, otherUnitId)]);
  const [evA, evB] = await Promise.all([conflictEvidence(wsId, a.id, a.version), conflictEvidence(wsId, b.id, b.version)]);
  if (evA?.otherUnitId !== b.id && evB?.otherUnitId !== a.id) throw new HttpError(409, GOVERNANCE_COPY.noConflict);

  const pair = [unitId, otherUnitId].sort() as [string, string];
  const record: ConflictRecord = {
    unitIds: pair,
    versions: { [a.id]: a.version, [b.id]: b.version },
    authoritativeUnitId,
    rationale,
    resolvedBy: actor.personaId,
    resolvedAt: nowIso(),
  };
  await getStore().set(ws(wsId).conflict(conflictId(unitId, otherUnitId)), record);
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.conflict_resolved,
    targetType: "unit",
    targetId: unitId,
    before: null,
    after: { otherUnitId, authoritativeUnitId, rationale, versions: record.versions },
  });
  return a;
}
