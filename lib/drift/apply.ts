import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getAi } from "@/lib/ai/ai";
import { UpstreamError } from "@/lib/ai/errors";
import { HttpError } from "@/lib/auth/guard";
import { runChecks } from "@/lib/checks";
import { unitText } from "@/lib/checks/text";
import { DRIFT_COPY } from "@/lib/copy/drift";
import { ws } from "@/lib/db/paths";
import { getStore, type TxStore } from "@/lib/db/store";
import type {
  ArticleBody,
  DriftAlert,
  DriftOutcome,
  Section,
  Source,
  SourceChange,
  SourceVersion,
  TaskBody,
  Unit,
  UnitBody,
  UnitVersion,
} from "@/lib/domain/schemas";
import { AUDIT_ACTIONS, audit } from "@/lib/governance/audit";
import {
  assertPersona,
  contentHashOf,
  ensureCan,
  governedTransaction,
  nowIso,
  type Actor,
  type UnitWithId,
} from "@/lib/governance/common";
import { readReviews, requiredStages, reviewId } from "@/lib/governance/reviews";
import { isTooShort, validateVerbatim } from "@/lib/pipeline/extractUnits";
import { loadJob, runIngest } from "@/lib/pipeline/ingest";
import { TranslationIncompleteError, translateUnit } from "@/lib/pipeline/translate";
import { DRIFT_UPDATE_PROMPT_VERSION, DRIFT_UPDATE_SYSTEM, DriftUpdateSchemas, driftUpdateUser } from "@/lib/prompts/driftUpdate";
import { invalidateRetrievalCache } from "@/lib/retrieval/cache";
import { bumpContentGeneration } from "@/lib/retrieval/generation";
import { MAX_UNIT_TITLE_CHARS } from "@/lib/studio/limits";
import { AiCapError } from "@/lib/workspace/usage";
import { driftScope, refersToTouched, type SectionDiff } from "./diff";
import { DRIFT_INGEST_HOOKS, DRIFT_JOB_PREFIX } from "./hooks";

/** Who drafted a drift proposal. Not a persona, so it can never submit, approve or publish. */
export const DRIFT_ACTOR = "system:drift";
/** A run that has not refreshed its lease within this time is treated as stopped, so another run may continue it. */
export const DRIFT_LEASE_MS = 5 * 60_000;
/**
 * Cost bound (decision log): one run asks the model to draft at most this many proposals and translations.
 * Units past the bound are still marked stale and say why no update was drafted.
 */
export const MAX_DRIFT_GENERATIONS = 24;

/** Sources with a committed next version to simulate (spec 7.13: source 1, the Rx explainer). */
export const DRIFT_UPDATES: Readonly<Record<string, string>> = { "rx-pricing": "rx-pricing-v2.md" };
export const canSimulate = (sourceId: string) => Object.hasOwn(DRIFT_UPDATES, sourceId);

/** One alert per source version, so a repeated or concurrent run finds the same record. */
export const driftAlertId = (sourceId: string, toVersion: number) => `drift_${sourceId}_v${toVersion}`;

export type DriftAlertRow = DriftAlert & { id: string };
type Content = Pick<Unit, "title" | "summary" | "body">;
type Draft =
  | { ok: true; content: Content; changeSummary: string; origin: Unit["origin"] }
  | { ok: false; reason: NonNullable<DriftOutcome["reason"]> };

/** Everything one run needs while it handles the affected units. */
type Run = {
  wsId: string;
  actor: Actor;
  alertId: string;
  sourceId: string;
  fromVersion: number;
  toVersion: number;
  before: SourceVersion;
  after: SourceVersion;
  diff: SectionDiff;
  /** Old section ids whose text changed or that were removed. */
  touched: Set<string>;
  touchedHashes: Set<string>;
  generations: number;
  aiCalls: number;
  /** Set when today's AI limit is reached, so no further model call is tried. */
  aiStopped: boolean;
};

const systemAudit = { actorId: DRIFT_ACTOR, actorRole: "system" } as const;
const unitTarget = (id: string) => ({ type: "unit", id });

function newAlert(sourceId: string, fromVersion: number, toVersion: number, actor: Actor): DriftAlert {
  return {
    sourceId,
    fromVersion,
    toVersion,
    changedSections: [],
    addedSections: [],
    removedSections: [],
    affectedUnitIds: [],
    proposedUnitVersions: [],
    outcomes: [],
    status: "open",
    phase: "running",
    aiCalls: 0,
    jobId: null,
    lease: null,
    createdAt: nowIso(),
    createdBy: actor.personaId,
    completedAt: null,
  };
}

/**
 * Takes the alert's lease in a transaction. A finished alert is returned as is, so a repeated run changes
 * nothing. A run still holding a fresh lease makes a concurrent one wait with a 409; an expired lease (a run
 * that stopped) is taken over and the new run continues where the old one stopped.
 */
async function claimLease(wsId: string, actor: Actor, alertId: string, base: () => DriftAlert, token: string) {
  const alertPath = ws(wsId).driftAlert(alertId);
  return governedTransaction(wsId, actor, { type: "drift", id: alertId }, async (tx) => {
    const cur = await tx.get<DriftAlert>(alertPath);
    if (cur?.phase === "complete") return { alert: cur, complete: true };
    const held =
      cur?.phase === "running" &&
      cur.lease !== null &&
      cur.lease.token !== token &&
      Date.now() - Date.parse(cur.lease.at) < DRIFT_LEASE_MS;
    if (held) throw new HttpError(409, DRIFT_COPY.inProgress);
    const next: DriftAlert = { ...(cur ?? base()), phase: "running", lease: { token, at: nowIso() } };
    tx.set(alertPath, next);
    return { alert: next, complete: false };
  });
}

async function readUpdate(file: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await fs.readFile(path.join(process.cwd(), "seed", "sources", file)));
  } catch {
    return null;
  }
}

export type SimulateResult = { alert: DriftAlertRow; alreadyApplied: boolean };

/**
 * A saved version that the source's pieces have not been compared with yet: from the newest version any piece
 * was built from (or a finished change brought them to) to the source's current version. Null when there is
 * nothing to apply, for example a source with no pieces or one that is up to date.
 */
export async function pendingChange(wsId: string, sourceId: string): Promise<{ fromVersion: number; toVersion: number } | null> {
  const store = getStore();
  const p = ws(wsId);
  const source = await store.get<Source>(p.source(sourceId));
  if (!source || source.status === "retired" || source.status === "ingesting" || source.currentVersion < 2) return null;
  const units = await store.list<Unit>(p.units());
  const refs = units
    .filter((u) => u.status !== "retired")
    .flatMap((u) => u.sourceRefs.filter((r) => r.sourceId === sourceId).map((r) => r.sourceVersion));
  if (refs.length === 0) return null;
  const alerts = await store.list<DriftAlert>(p.drift());
  const applied = alerts.filter((a) => a.sourceId === sourceId && a.phase === "complete").map((a) => a.toVersion);
  const fromVersion = Math.max(...refs, ...applied);
  return fromVersion < source.currentVersion ? { fromVersion, toVersion: source.currentVersion } : null;
}

/**
 * "Apply document change" (spec 7.13, generalised from Simulate source update): compares a saved newer version
 * of any source with the version its pieces were built from, through applyDrift (lease, progress and resume
 * included; running it again continues or returns the finished alert). For the sample with a committed next
 * version and nothing saved yet, it ingests that version first, as Simulate source update did. Author or Admin.
 */
export async function applyDocumentChange(
  wsId: string,
  actor: Actor,
  sourceId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<SimulateResult> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "simulateDrift", { type: "source", id: sourceId });
  const source = await getStore().get<Source>(ws(wsId).source(sourceId));
  if (!source) throw new HttpError(404, DRIFT_COPY.notFound);
  if (source.status === "retired") throw new HttpError(409, DRIFT_COPY.retired);
  if (source.status === "ingesting") throw new HttpError(409, DRIFT_COPY.busy);
  const pending = await pendingChange(wsId, sourceId);
  if (pending) {
    const existing = await getStore().get<DriftAlert>(ws(wsId).driftAlert(driftAlertId(sourceId, pending.toVersion)));
    const alert = await applyDrift(wsId, actor, sourceId, pending.fromVersion, pending.toVersion);
    return { alert, alreadyApplied: existing?.phase === "complete" };
  }
  if (canSimulate(sourceId)) return simulateDrift(wsId, actor, sourceId, opts);
  // A change already applied returns its alert; otherwise there is nothing newer to apply.
  const alerts = (await getStore().list<DriftAlert>(ws(wsId).drift())).filter((a) => a.sourceId === sourceId && a.phase === "complete");
  const latest = alerts.sort((a, b) => b.toVersion - a.toVersion)[0];
  if (latest) return { alert: { ...latest, id: driftAlertId(sourceId, latest.toVersion) }, alreadyApplied: true };
  throw new HttpError(409, DRIFT_COPY.noUpdate);
}

/**
 * "Simulate source update" (spec 7.13): ingests the source's committed next version through the same ingest
 * steps, then applies drift. Running it again returns the alert of the version already applied. Author or Admin.
 */
export async function simulateDrift(
  wsId: string,
  actor: Actor,
  sourceId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<SimulateResult> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "simulateDrift", { type: "source", id: sourceId });
  if (!canSimulate(sourceId)) throw new HttpError(404, DRIFT_COPY.noUpdate);
  const store = getStore();
  const p = ws(wsId);
  const source = await store.get<Source>(p.source(sourceId));
  if (!source) throw new HttpError(404, DRIFT_COPY.notFound);
  if (source.status === "retired") throw new HttpError(409, DRIFT_COPY.retired);
  const file = DRIFT_UPDATES[sourceId];
  const bytes = await readUpdate(file);
  if (!bytes) throw new HttpError(404, DRIFT_COPY.noUpdate);
  const rawHash = createHash("sha256").update(bytes).digest("hex");

  const versions = await store.list<SourceVersion>(p.sourceVersions(sourceId));
  const match = versions.find((v) => v.rawHash === rawHash);
  let fromVersion: number;
  let toVersion: number;
  if (match) {
    toVersion = Number(match.id);
    const earlier = versions.map((v) => Number(v.id)).filter((n) => n < toVersion);
    if (earlier.length === 0) throw new HttpError(409, DRIFT_COPY.noUpdate);
    fromVersion = Math.max(...earlier);
  } else {
    if (source.currentVersion < 1) throw new HttpError(409, DRIFT_COPY.notReady);
    if (source.status === "ingesting") throw new HttpError(409, DRIFT_COPY.busy);
    fromVersion = source.currentVersion;
    toVersion = fromVersion + 1;
  }

  const alertId = driftAlertId(sourceId, toVersion);
  const alertPath = p.driftAlert(alertId);
  const token = randomUUID();
  const claim = await claimLease(wsId, actor, alertId, () => newAlert(sourceId, fromVersion, toVersion, actor), token);
  if (claim.complete) return { alert: { ...claim.alert, id: alertId }, alreadyApplied: true };

  try {
    const ready = match !== undefined && match.sections.length > 0 && source.status !== "ingesting";
    if (!ready) {
      // A fresh ingest, or the continuation of this alert's own interrupted ingest.
      const job = claim.alert.jobId ? await loadJob(wsId, claim.alert.jobId) : null;
      if (match && !job) throw new HttpError(409, DRIFT_COPY.busy);
      const jobId = job?.id ?? `${DRIFT_JOB_PREFIX}${sourceId}_v${toVersion}_${token.slice(0, 8)}`;
      if (!job) await store.update(alertPath, { jobId });
      const next = job?.steps.find((s) => s.status !== "passed" && s.status !== "warning");
      const result = await runIngest(
        {
          wsId,
          actorId: actor.personaId,
          actorRole: actor.role,
          kb: source.kb,
          // Named after the source, so the ingest updates this source instead of creating another.
          file: { name: `${sourceId}${path.extname(file)}`, bytes },
          jobId,
          hooks: DRIFT_INGEST_HOOKS,
          ...(job && next ? { resumeFrom: next.name } : {}),
          ...(opts.signal ? { signal: opts.signal } : {}),
        },
        () => {},
      );
      const now = await store.get<Source>(p.source(sourceId));
      if ((result.status !== "passed" && result.status !== "warning") || now?.currentVersion !== toVersion) {
        throw new HttpError(503, DRIFT_COPY.ingestFailed);
      }
    }
  } catch (e) {
    await store.update(alertPath, { phase: "failed", lease: null });
    if (e instanceof HttpError || e instanceof AiCapError) throw e;
    console.error("Drift ingest failed", e instanceof Error ? e.name : "error");
    throw new HttpError(503, DRIFT_COPY.ingestFailed);
  }

  const alert = await applyDrift(wsId, actor, sourceId, fromVersion, toVersion, { leaseToken: token });
  return { alert, alreadyApplied: false };
}

/**
 * Spec 7.13 and 9.4: compares two ingested versions of a source and handles every unit that uses a changed or
 * removed section (including refs inherited by canonical units through merges):
 * - published: marked stale (it keeps serving `published`), and the model proposes a new working version
 *   (`ai_proposed_update`, draft) for the Author to submit; beside unsubmitted edits it is kept as a suggestion;
 * - never published: a "Source changed" warning, checks rerun, approvals in flight withdrawn;
 * - retired: ignored.
 * Spanish variants with a published copy are marked stale and get a new translation proposal. Writes one drift
 * alert listing every affected unit and what happened to it. Safe to run again: a finished alert is returned
 * unchanged and an interrupted one continues with the units it had not handled.
 */
export async function applyDrift(
  wsId: string,
  actor: Actor,
  sourceId: string,
  fromVersion: number,
  toVersion: number,
  opts: { leaseToken?: string } = {},
): Promise<DriftAlertRow> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "simulateDrift", { type: "source", id: sourceId });
  const store = getStore();
  const p = ws(wsId);
  const [before, after] = await Promise.all([
    store.get<SourceVersion>(p.sourceVersion(sourceId, fromVersion)),
    store.get<SourceVersion>(p.sourceVersion(sourceId, toVersion)),
  ]);
  if (!before || !after || after.sections.length === 0) throw new HttpError(404, DRIFT_COPY.versionMissing);

  const alertId = driftAlertId(sourceId, toVersion);
  const alertPath = p.driftAlert(alertId);
  const token = opts.leaseToken ?? randomUUID();
  const claim = await claimLease(wsId, actor, alertId, () => newAlert(sourceId, fromVersion, toVersion, actor), token);
  if (claim.complete) return { ...claim.alert, id: alertId };

  const scope = driftScope(before.sections, after.sections);
  const { diff, touched } = scope;
  const run: Run = {
    wsId,
    actor,
    alertId,
    sourceId,
    fromVersion,
    toVersion,
    before,
    after,
    diff,
    touched,
    touchedHashes: scope.touchedHashes,
    generations: 0,
    aiCalls: claim.alert.aiCalls,
    aiStopped: false,
  };
  await store.update(alertPath, {
    changedSections: diff.changed,
    addedSections: diff.added,
    removedSections: diff.removed,
  });

  // English first, so a Spanish variant can translate its English proposal.
  const affected = (await store.list<Unit>(p.units()))
    .filter((u) => usesTouched(run, u))
    .sort((a, b) => (a.language === b.language ? a.id.localeCompare(b.id) : a.language === "en" ? -1 : 1));
  const outcomes = new Map(claim.alert.outcomes.map((o) => [o.unitId, o]));
  try {
    for (const u of affected) {
      if (outcomes.has(u.id)) continue;
      outcomes.set(u.id, await handleUnit(run, u, outcomes));
      await store.update(alertPath, { outcomes: [...outcomes.values()], aiCalls: run.aiCalls, lease: { token, at: nowIso() } });
    }
    await moveRefs(run);
  } finally {
    // Whatever was marked stale must reach the channels' next answer, on every instance.
    invalidateRetrievalCache(wsId);
    await bumpContentGeneration(getStore(), wsId).catch((e) => console.error("Content generation bump failed", wsId, e instanceof Error ? e.name : "error"));
  }

  const list = [...outcomes.values()];
  const done = {
    affectedUnitIds: list.map((o) => o.unitId),
    proposedUnitVersions: list.flatMap((o) => (o.proposedVersion ? [{ unitId: o.unitId, proposedVersion: o.proposedVersion }] : [])),
    outcomes: list,
    aiCalls: run.aiCalls,
    phase: "complete" as const,
    lease: null,
    completedAt: nowIso(),
  };
  await store.update(alertPath, done);
  await audit(wsId, {
    actorId: actor.personaId,
    actorRole: actor.role,
    action: AUDIT_ACTIONS.drift_applied,
    targetType: "source",
    targetId: sourceId,
    before: { version: fromVersion },
    after: {
      version: toVersion,
      alertId,
      changedSections: diff.changed.length,
      affectedUnits: list.length,
      proposed: done.proposedUnitVersions.length,
      aiCalls: run.aiCalls,
      prompt: DRIFT_UPDATE_PROMPT_VERSION,
    },
  });
  console.log(
    JSON.stringify({
      severity: "INFO",
      message: "drift",
      workspaceId: wsId,
      alertId,
      affectedUnits: list.length,
      proposed: done.proposedUnitVersions.length,
      aiCalls: run.aiCalls,
    }),
  );
  const saved = await store.get<DriftAlert>(alertPath);
  return { ...(saved ?? { ...claim.alert, ...done }), id: alertId };
}

/** True when a unit refers to a changed or removed section of the old version, by id or by section hash. */
function usesTouched(run: Run, u: Unit): boolean {
  return refersToTouched({ diff: run.diff, touched: run.touched, touchedHashes: run.touchedHashes }, run.sourceId, run.fromVersion, u);
}

const marker = (run: Run, unitVersion: number): SourceChange => ({
  alertId: run.alertId,
  sourceId: run.sourceId,
  fromVersion: run.fromVersion,
  toVersion: run.toVersion,
  unitVersion,
  at: nowIso(),
});

async function handleUnit(run: Run, raw: UnitWithId | (Unit & { id: string }), outcomes: Map<string, DriftOutcome>): Promise<DriftOutcome> {
  const base = { unitId: raw.id, language: raw.language, title: raw.title, previousVersion: raw.version };
  if (raw.status === "retired") return { ...base, kind: "ignored", servingState: raw.servingState };
  if (!raw.published) return sourceChanged(run, raw, base);

  const unit = await markStale(run, raw);
  if (!unit) return { ...base, kind: "ignored", servingState: raw.servingState };
  const draft = unit.language === "es" ? await draftTranslation(run, unit, outcomes) : await draftUpdate(run, unit);
  if (!draft.ok) return { ...base, kind: "not_drafted", servingState: "stale", reason: draft.reason };

  const suggestion = (reason: "unsubmitted_edits" | "work_in_progress" | "changed_during_run"): DriftOutcome => ({
    ...base,
    kind: "suggested",
    servingState: "stale",
    reason,
    changeSummary: draft.changeSummary,
    suggestion: draft.content,
  });
  // Any working copy ahead of the published version is a person's work (a draft, a version in review or one
  // approved and not yet published): the update is shown beside it and never replaces it.
  if (unit.version !== unit.published?.version) {
    return suggestion(unit.status === "draft" || unit.status === "changes_requested" ? "unsubmitted_edits" : "work_in_progress");
  }
  const saved = await saveProposal(run, unit, draft);
  if (!saved) return suggestion("changed_during_run");
  return {
    ...base,
    kind: unit.language === "es" ? "translation_proposed" : "proposed",
    servingState: "stale",
    proposedVersion: saved.version,
    changeSummary: draft.changeSummary,
  };
}

/** Marks a published unit stale. It keeps serving `published` until the update is approved and published. */
async function markStale(run: Run, u: UnitWithId): Promise<UnitWithId | null> {
  const unitPath = ws(run.wsId).unit(u.id);
  const updated = await governedTransaction(run.wsId, run.actor, unitTarget(u.id), async (tx) => {
    const cur = await tx.get<Unit>(unitPath);
    if (!cur || cur.status === "retired" || !cur.published) return null;
    const patch = { servingState: "stale" as const, sourceChange: marker(run, cur.version), updatedAt: nowIso() };
    tx.update(unitPath, patch);
    bumpContentGeneration(tx, run.wsId);
    return { before: cur.servingState, unit: { ...cur, ...patch, id: u.id } };
  });
  if (!updated) return null;
  await audit(run.wsId, {
    ...systemAudit,
    action: AUDIT_ACTIONS.unit_marked_stale,
    targetType: "unit",
    targetId: u.id,
    before: { servingState: updated.before },
    after: { servingState: "stale", publishedVersion: updated.unit.published?.version ?? null, alertId: run.alertId },
  });
  return updated.unit;
}

/** Snapshots the current version if it was never snapshotted, and removes its pending reviews. */
async function retireVersionState(tx: TxStore, wsId: string, id: string, cur: Unit): Promise<void> {
  const p = ws(wsId);
  const stages = requiredStages(cur);
  const reviews = await readReviews(tx, wsId, id, cur.version, stages);
  const snap = await tx.get<UnitVersion>(p.unitVersion(id, cur.version));
  if (!snap) {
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
    tx.set(p.unitVersion(id, cur.version), old);
  }
  for (const stage of stages) {
    if (reviews[stage] && reviews[stage].decision === null) tx.delete(p.review(reviewId(id, cur.version, stage)));
  }
}

/**
 * Saves the proposal as a new draft working version, with the same rules as an edit: approvals of the old
 * version stop counting and `published` is untouched. Returns null when the unit changed since it was read.
 */
async function saveProposal(run: Run, expected: UnitWithId, draft: Extract<Draft, { ok: true }>): Promise<UnitWithId | null> {
  const p = ws(run.wsId);
  let body = draft.content.body;
  if (body.type === "script") body = { ...body, approvedTextHash: "" };
  const content = { title: draft.content.title, summary: draft.content.summary, body };
  const [draftEmbedding] = await getAi().embed([unitText(content)], run.wsId);
  run.aiCalls += 1;

  const updated = await governedTransaction(run.wsId, run.actor, unitTarget(expected.id), async (tx) => {
    const cur = await tx.get<Unit>(p.unit(expected.id));
    if (
      !cur ||
      cur.status === "retired" ||
      cur.version !== expected.version ||
      cur.updatedAt !== expected.updatedAt ||
      cur.version !== cur.published?.version
    ) {
      return null;
    }
    await retireVersionState(tx, run.wsId, expected.id, cur);
    const at = nowIso();
    const version = cur.version + 1;
    const contentHash = contentHashOf(content);
    const snap: UnitVersion = {
      version,
      type: cur.type,
      ...content,
      contentHash,
      status: "draft",
      changeSummary: draft.changeSummary,
      createdAt: at,
      createdBy: DRIFT_ACTOR,
      origin: draft.origin,
    };
    tx.set(p.unitVersion(expected.id, version), snap);
    const patch = {
      ...content,
      version,
      status: "draft" as const,
      contentHash,
      draftEmbedding,
      origin: draft.origin,
      servingState: "stale" as const,
      sourceChange: { ...marker(run, version), proposedVersion: version },
      updatedAt: at,
    };
    tx.update(p.unit(expected.id), patch);
    bumpContentGeneration(tx, run.wsId);
    return { ...cur, ...patch, id: expected.id };
  });
  if (!updated) return null;
  await audit(run.wsId, {
    ...systemAudit,
    action: AUDIT_ACTIONS.unit_update_proposed,
    targetType: "unit",
    targetId: expected.id,
    before: { version: expected.version, status: expected.status },
    after: { version: updated.version, status: "draft", origin: draft.origin, comment: draft.changeSummary },
  });
  await runChecks(run.wsId, updated);
  return updated;
}

/**
 * A never published unit: no proposal. It gets the "Source changed" warning and its checks rerun. Approvals in
 * flight for its current version are withdrawn by moving the same content to a new draft version, so the old
 * decisions stay in the history but no longer count; the Author submits again.
 */
async function sourceChanged(
  run: Run,
  u: UnitWithId,
  base: Pick<DriftOutcome, "unitId" | "language" | "title" | "previousVersion">,
): Promise<DriftOutcome> {
  const p = ws(run.wsId);
  const result = await governedTransaction(run.wsId, run.actor, unitTarget(u.id), async (tx) => {
    const cur = await tx.get<Unit>(p.unit(u.id));
    if (!cur || cur.status === "retired" || cur.published) return null;
    const stages = requiredStages(cur);
    const reviews = await readReviews(tx, run.wsId, u.id, cur.version, stages);
    const inFlight =
      cur.status === "in_review" || cur.status === "approved" || Object.values(reviews).some((r) => r?.decision === "approved");
    const at = nowIso();
    if (!inFlight) {
      const patch = { sourceChange: marker(run, cur.version), updatedAt: at };
      tx.update(p.unit(u.id), patch);
      return { unit: { ...cur, ...patch, id: u.id }, withdrawn: false };
    }
    await retireVersionState(tx, run.wsId, u.id, cur);
    const version = cur.version + 1;
    const snap: UnitVersion = {
      version,
      type: cur.type,
      title: cur.title,
      summary: cur.summary,
      body: cur.body,
      contentHash: cur.contentHash,
      status: "draft",
      changeSummary: DRIFT_COPY.sourceChanged,
      createdAt: at,
      createdBy: DRIFT_ACTOR,
    };
    tx.set(p.unitVersion(u.id, version), snap);
    const patch = { version, status: "draft" as const, sourceChange: marker(run, version), updatedAt: at };
    tx.update(p.unit(u.id), patch);
    return { unit: { ...cur, ...patch, id: u.id }, withdrawn: true };
  });
  if (!result) return { ...base, kind: "ignored", servingState: u.servingState };
  await audit(run.wsId, {
    ...systemAudit,
    action: AUDIT_ACTIONS.unit_source_changed,
    targetType: "unit",
    targetId: u.id,
    before: { version: u.version, status: u.status },
    after: { version: result.unit.version, status: result.unit.status, approvalsWithdrawn: result.withdrawn, alertId: run.alertId },
  });
  await runChecks(run.wsId, result.unit);
  return { ...base, kind: "source_changed", servingState: null, approvalsWithdrawn: result.withdrawn };
}

/** The old and new text of the sections this unit uses that changed or were removed. */
function changedSectionsFor(run: Run, u: Unit): { before: Section[]; after: Section[] } {
  const own = new Set(
    u.sourceRefs
      .filter((r) => r.sourceId === run.sourceId)
      .flatMap((r) => run.before.sections.filter((s) => s.hash === r.sectionHash || (r.sourceVersion === run.fromVersion && s.id === r.sectionId)))
      .map((s) => s.id),
  );
  const pairs = run.diff.pairs.filter((pr) => pr.changed && own.has(pr.before.id));
  const removed = run.before.sections.filter((s) => own.has(s.id) && run.diff.removed.includes(s.id));
  return { before: [...pairs.map((pr) => pr.before), ...removed], after: pairs.map((pr) => pr.after) };
}

/** The unit's text fields in the shape the model updates (the same shape the translation uses). */
function modelShape(u: Content): unknown {
  const { title, summary, body } = u;
  switch (body.type) {
    case "article":
      return { type: "article", title, summary, sections: body.sections };
    case "task":
      return {
        type: "task",
        title,
        summary,
        trigger: body.trigger,
        inputs: body.inputs,
        steps: body.steps.map((s) => ({ id: s.id, text: s.text, branchConditions: (s.branches ?? []).map((b) => b.condition) })),
      };
    case "script":
      return { type: "script", usage: body.usage, title, summary, lines: body.lines.map((l) => ({ id: l.id, text: l.text })) };
  }
}

/** Counts a model call against the run's bound. Returns the reason to skip it, or null to go ahead. */
function spend(run: Run): "paused" | "limit" | null {
  if (run.aiStopped) return "paused";
  if (run.generations >= MAX_DRIFT_GENERATIONS) return "limit";
  run.generations += 1;
  run.aiCalls += 1;
  return null;
}

function failure(run: Run, e: unknown): Draft {
  if (e instanceof AiCapError) {
    run.aiStopped = true;
    return { ok: false, reason: "paused" };
  }
  if (e instanceof UpstreamError) return { ok: false, reason: "upstream" };
  if (e instanceof TranslationIncompleteError) return { ok: false, reason: "incomplete" };
  console.error("Drift proposal failed", e instanceof Error ? e.name : "error");
  return { ok: false, reason: "invalid_output" };
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Asks the model to update one English unit for the source change. Script lines must be found word for word
 * in the new source (the same check extraction uses), so the model never supplies script wording.
 */
async function draftUpdate(run: Run, u: UnitWithId): Promise<Draft> {
  const skip = spend(run);
  if (skip) return { ok: false, reason: skip };
  const sections = changedSectionsFor(run, u);
  let data: unknown;
  try {
    const res = await getAi().generate({
      system: DRIFT_UPDATE_SYSTEM,
      user: driftUpdateUser({
        unitJson: JSON.stringify(modelShape(u)),
        before: sections.before,
        after: sections.after,
        newSource: run.after.scrubbedText,
      }),
      schema: DriftUpdateSchemas[u.type] as (typeof DriftUpdateSchemas)["article"],
      temperature: 0,
      wsId: run.wsId,
    });
    data = res.data;
  } catch (e) {
    return failure(run, e);
  }
  return buildDraft(u, data, run.after.scrubbedText);
}

/** Turns the model's text fields into a unit body with the unit's own structure, or says why it can't. */
export function buildDraft(u: Content, raw: unknown, newSource: string): Draft {
  const parsed = DriftUpdateSchemas[u.body.type].safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid_output" };
  const data = parsed.data;
  const title = (clean(data.title) || u.title).slice(0, MAX_UNIT_TITLE_CHARS);
  const summary = data.summary.trim() || u.summary;
  const changeSummary = clean(data.changeSummary).slice(0, 500) || DRIFT_COPY.proposalSummary;
  const done = (body: UnitBody): Draft => ({ ok: true, content: { title, summary, body }, changeSummary, origin: "ai_proposed_update" });
  const body = u.body;

  if (body.type === "article" && "sections" in data) {
    const sections = data.sections
      .map((s) => ({ heading: s.heading.trim(), text: s.text.trim() }))
      .filter((s) => s.heading || s.text);
    if (sections.length === 0 || sections.some((s) => !s.text)) return { ok: false, reason: "invalid_output" };
    return done({ type: "article", sections } satisfies ArticleBody);
  }
  if (body.type === "task" && "steps" in data) {
    const short =
      !data.trigger.trim() ||
      data.inputs.length < body.inputs.length ||
      data.steps.length < body.steps.length ||
      body.steps.some((st, i) => !data.steps[i]?.text.trim() || (data.steps[i]?.branchConditions.length ?? 0) < (st.branches?.length ?? 0));
    if (short) return { ok: false, reason: "incomplete" };
    const out: TaskBody = {
      type: "task",
      trigger: data.trigger.trim(),
      inputs: body.inputs.map((inp, i) => ({
        name: data.inputs[i].name.trim() || inp.name,
        description: data.inputs[i].description.trim() || inp.description,
      })),
      steps: body.steps.map((s, i) => ({
        ...s,
        text: data.steps[i].text.trim(),
        ...(s.branches
          ? { branches: s.branches.map((b, j) => ({ ...b, condition: data.steps[i].branchConditions[j].trim() || b.condition })) }
          : {}),
      })),
    };
    return done(out);
  }
  if (body.type === "script" && "lines" in data) {
    const lines = data.lines.map((l) => l.text.trim());
    if (lines.length !== body.lines.length) return { ok: false, reason: "incomplete" };
    if (lines.some(isTooShort) || !validateVerbatim(lines, newSource).ok) return { ok: false, reason: "verbatim_not_found" };
    return done({
      type: "script",
      usage: body.usage,
      lines: body.lines.map((l, i) => ({ ...l, text: lines[i] })),
      approvedTextHash: "",
    });
  }
  return { ok: false, reason: "invalid_output" };
}

/**
 * A new Spanish translation for a stale Spanish variant, only from English text that reflects the new source:
 * the English proposal saved in this run, or the English published copy when that is current (live and not
 * touched by this change). Otherwise the variant stays stale and waits for the English update, so a translation
 * of outdated English is never proposed.
 */
async function draftTranslation(run: Run, u: UnitWithId, outcomes: Map<string, DriftOutcome>): Promise<Draft> {
  if (!u.translationOf) return { ok: false, reason: "no_english" };
  const enOutcome = outcomes.get(u.translationOf);
  const en = await getStore().get<Unit>(ws(run.wsId).unit(u.translationOf));
  if (!en || en.status === "retired") return { ok: false, reason: "no_english" };
  let english: Content | null = null;
  if (enOutcome?.kind === "proposed" && enOutcome.proposedVersion === en.version) english = en;
  else if (!enOutcome && en.published && en.servingState === "live") english = en.published;
  if (!english) return { ok: false, reason: "no_english" };
  const skip = spend(run);
  if (skip) return { ok: false, reason: skip };
  try {
    const t = await translateUnit({ title: english.title, summary: english.summary, body: english.body }, run.wsId);
    if (!t.title.trim()) return { ok: false, reason: "invalid_output" };
    return {
      ok: true,
      content: { title: clean(t.title).slice(0, MAX_UNIT_TITLE_CHARS), summary: t.summary.trim() || u.summary, body: t.body },
      changeSummary: DRIFT_COPY.translationSummary,
      origin: "ai_translated",
    };
  } catch (e) {
    return failure(run, e);
  }
}

/**
 * Points every live unit's refs to this source at the new version: a matched section keeps the unit linked, so
 * the source page highlights it and the next change is compared from here. Retired units keep their refs.
 */
async function moveRefs(run: Run): Promise<void> {
  const store = getStore();
  const p = ws(run.wsId);
  const next = new Map(run.diff.pairs.map((pr) => [pr.before.id, pr.after]));
  const idByHash = new Map(run.before.sections.map((s) => [s.hash, s.id]));
  const needsMove = (u: Unit) =>
    u.status !== "retired" && u.sourceRefs.some((r) => r.sourceId === run.sourceId && r.sourceVersion !== run.toVersion);
  for (const listed of await store.list<Unit>(p.units())) {
    if (!needsMove(listed)) continue;
    // Read and rewrite in one transaction, so refs another action adds meanwhile (a merge) are never lost.
    await governedTransaction(run.wsId, run.actor, unitTarget(listed.id), async (tx) => {
      const u = await tx.get<Unit>(p.unit(listed.id));
      if (!u || !needsMove(u)) return;
      const refs: Unit["sourceRefs"] = [];
      for (const r of u.sourceRefs) {
        let ref = r;
        if (r.sourceId === run.sourceId && r.sourceVersion !== run.toVersion) {
          const oldId = r.sourceVersion === run.fromVersion ? r.sectionId : idByHash.get(r.sectionHash);
          const s = oldId ? next.get(oldId) : undefined;
          if (s) ref = { sourceId: run.sourceId, sourceVersion: run.toVersion, sectionId: s.id, sectionHash: s.hash };
        }
        const dup = refs.some((x) => x.sourceId === ref.sourceId && x.sourceVersion === ref.sourceVersion && x.sectionId === ref.sectionId);
        if (!dup) refs.push(ref);
      }
      tx.update(p.unit(listed.id), { sourceRefs: refs });
    });
  }
}
