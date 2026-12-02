/** Server side reads for the Document changes (drift) screens, spec 8.5. */
import { unitText } from "@/lib/checks/text";
import { DRIFT_SCREEN } from "@/lib/copy/drift";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { DriftAlert, DriftOutcome, Source, SourceVersion, Unit, UnitVersion } from "@/lib/domain/schemas";
import { canSimulate, pendingChange } from "@/lib/drift/apply";
import { waitingFor, waitingSummary } from "./waiting";
import { pairSections, sectionChanges, type SectionChange } from "@/lib/drift/diff";
import { needsSourceChangeConfirmation, reflectsSourceChange, sourceChangePending } from "@/lib/drift/serving";
import { readReviews, requiredStages } from "@/lib/governance/reviews";
import type { UnitRow } from "./data";
import { currentStage, type Badge, type Stage } from "./status";

export type AlertRow = DriftAlert & { id: string };
export type AlertState = "running" | "failed" | "open" | "resolved";

export const ALERT_BADGES: Record<AlertState, Badge> = {
  running: { tone: "info", label: DRIFT_SCREEN.statusRunning },
  failed: { tone: "warning", label: DRIFT_SCREEN.statusFailed },
  open: { tone: "stale", label: DRIFT_SCREEN.statusOpen },
  resolved: { tone: "success", label: DRIFT_SCREEN.statusResolved },
};

/** Whether an affected unit still needs its update approved and published (or, never published, an edit). */
function stillWaiting(o: DriftOutcome, unit: Unit | undefined, alertId: string): boolean {
  if (!unit || unit.status === "retired" || o.kind === "ignored") return false;
  if (unit.published) return unit.servingState === "stale";
  return unit.sourceChange?.alertId === alertId && unit.sourceChange.unitVersion === unit.version;
}

function stateOf(alert: DriftAlert, waiting: number): AlertState {
  if (alert.phase === "running") return "running";
  if (alert.phase === "failed") return "failed";
  return waiting === 0 ? "resolved" : "open";
}

export type DriftListItem = AlertRow & { sourceTitle: string; waiting: number; waitingSummary: string; state: AlertState };
export type SimulatableSource = {
  id: string;
  title: string;
  version: number;
  appliedAlertId: string | null;
  /** A saved newer version waits to be compared with the pieces (versions from and to). */
  pending: { fromVersion: number; toVersion: number } | null;
};

/** Every drift alert, newest first, and the sources that have a sample update to simulate. */
export async function listDrift(wsId: string): Promise<{ alerts: DriftListItem[]; sources: SimulatableSource[] }> {
  const store = getStore();
  const p = ws(wsId);
  const [alerts, sources, units] = await Promise.all([
    store.list<DriftAlert>(p.drift()),
    store.list<Source>(p.sources()),
    store.list<Unit>(p.units()),
  ]);
  const titles = new Map(sources.map((s) => [s.id, s.title]));
  const byId = new Map(units.map((u) => [u.id, u]));
  // The current review stage of each unit in review, read once for every alert.
  const stages = new Map<string, Stage | null>();
  const stageOf = async (u: Unit & { id: string }): Promise<Stage | null> => {
    if (u.status !== "in_review") return null;
    if (!stages.has(u.id)) {
      const required = requiredStages(u);
      stages.set(u.id, currentStage(required, await readReviews(store, wsId, u.id, u.version, required)));
    }
    return stages.get(u.id) ?? null;
  };
  const items = (
    await Promise.all(
      alerts.map(async (a) => {
        const waitingUnits = a.outcomes.map((o) => byId.get(o.unitId)).filter((u, i): u is Unit & { id: string } => !!u && stillWaiting(a.outcomes[i], u, a.id));
        const whom = await Promise.all(waitingUnits.map(async (u) => waitingFor(u, await stageOf(u))));
        const waiting = waitingUnits.length;
        const state = stateOf(a, waiting);
        // A run in progress or stopped has nothing settled to summarise yet.
        const summary = state === "open" || state === "resolved" ? waitingSummary(whom) : "";
        return { ...a, sourceTitle: titles.get(a.sourceId) ?? a.sourceId, waiting, waitingSummary: summary, state };
      }),
    )
  ).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // Any document with a saved newer version can be applied; the sample also offers its committed update.
  const live = sources.filter((s) => s.status !== "retired" && s.currentVersion > 0);
  const pending = new Map(await Promise.all(live.map(async (s) => [s.id, await pendingChange(wsId, s.id)] as const)));
  const simulatable = live
    .filter((s) => pending.get(s.id) || canSimulate(s.id))
    .map((s) => ({
      id: s.id,
      title: s.title,
      version: s.currentVersion,
      appliedAlertId: items.find((a) => a.sourceId === s.id && a.phase === "complete")?.id ?? null,
      pending: pending.get(s.id) ?? null,
    }));
  return { alerts: items, sources: simulatable };
}

/** A change between two text blocks, for the side by side source diff. */
export type { SectionChange } from "@/lib/drift/diff";

export type AffectedUnit = {
  outcome: DriftOutcome;
  unit: UnitRow | null;
  stage: Stage | null;
  waiting: boolean;
};

export type Proposal = {
  outcome: DriftOutcome;
  unitId: string;
  title: string;
  kind: "proposal" | "suggestion";
  beforeLabelVersion: number;
  before: string;
  after: string;
  /** The unit has moved past the proposed version since. */
  superseded: boolean;
};

export type DriftDetail = {
  alert: AlertRow;
  sourceTitle: string;
  state: AlertState;
  sections: SectionChange[];
  units: AffectedUnit[];
  proposals: Proposal[];
};

const lean = (u: Unit & { id: string }): UnitRow => ({
  ...u,
  draftEmbedding: null,
  published: u.published ? { ...u.published, embedding: [] } : null,
});

/** One drift alert with the source diff, the affected units as they are now and each proposal against what is served. */
export async function getDriftDetail(wsId: string, alertId: string): Promise<DriftDetail | null> {
  const store = getStore();
  const p = ws(wsId);
  const alert = await store.get<DriftAlert>(p.driftAlert(alertId));
  if (!alert) return null;
  const [source, before, after] = await Promise.all([
    store.get<Source>(p.source(alert.sourceId)),
    store.get<SourceVersion>(p.sourceVersion(alert.sourceId, alert.fromVersion)),
    store.get<SourceVersion>(p.sourceVersion(alert.sourceId, alert.toVersion)),
  ]);

  const sections: SectionChange[] =
    before && after ? sectionChanges(before.sections, after.sections, pairSections(before.sections, after.sections)) : [];

  const units: AffectedUnit[] = [];
  const proposals: Proposal[] = [];
  for (const o of alert.outcomes) {
    const raw = await store.get<Unit>(p.unit(o.unitId));
    const unit = raw ? lean({ ...raw, id: o.unitId }) : null;
    let stage: Stage | null = null;
    if (unit?.status === "in_review") {
      const stages = requiredStages(unit);
      stage = currentStage(stages, await readReviews(store, wsId, unit.id, unit.version, stages));
    }
    units.push({ outcome: o, unit, stage, waiting: stillWaiting(o, raw ?? undefined, alertId) });

    if (o.proposedVersion && unit) {
      const snap = await store.get<UnitVersion>(p.unitVersion(o.unitId, o.proposedVersion));
      const served = unit.published;
      if (snap) {
        // Compared with what channels served when the proposal was made.
        const servedThen = served && served.version <= o.previousVersion ? served : null;
        proposals.push({
          outcome: o,
          unitId: o.unitId,
          title: snap.title,
          kind: "proposal",
          beforeLabelVersion: servedThen?.version ?? o.previousVersion,
          before: servedThen ? unitText(servedThen) : await previousText(o),
          after: unitText(snap),
          superseded: unit.version > o.proposedVersion,
        });
      }
    } else if (o.kind === "suggested" && o.suggestion && unit) {
      proposals.push({
        outcome: o,
        unitId: o.unitId,
        title: o.title,
        kind: "suggestion",
        beforeLabelVersion: unit.version,
        before: unitText(unit),
        after: unitText(o.suggestion),
        superseded: false,
      });
    }
  }

  async function previousText(o: DriftOutcome): Promise<string> {
    const snap = await store.get<UnitVersion>(p.unitVersion(o.unitId, o.previousVersion));
    return snap ? unitText(snap) : "";
  }

  const waiting = units.filter((u) => u.waiting).length;
  return {
    alert: { ...alert, id: alertId },
    sourceTitle: source?.title ?? alert.sourceId,
    state: stateOf(alert, waiting),
    sections,
    units,
    proposals,
  };
}

/** The drift alert that last touched a unit, for the notice on the unit editor. */
export async function driftNoticeFor(
  wsId: string,
  unit: Pick<UnitRow, "id" | "sourceChange">,
): Promise<{ alertId: string; suggestion: boolean } | null> {
  const change = unit.sourceChange;
  if (!change) return null;
  const alert = await getStore().get<DriftAlert>(ws(wsId).driftAlert(change.alertId));
  if (!alert) return null;
  return { alertId: change.alertId, suggestion: alert.outcomes.some((o) => o.unitId === unit.id && o.kind === "suggested" && o.suggestion) };
}

export type DriftReviewInfo = {
  alertId: string;
  sourceTitle: string;
  fromVersion: number;
  toVersion: number;
  /** A published unit kept stale by the change. */
  pending: boolean;
  /** This version is the drift proposal or a later one, so publishing it settles the change. */
  reflects: boolean;
  /** The final approver must confirm before publishing clears the stale flag. */
  needsConfirm: boolean;
  /** A suggestion drift kept beside a person's work: this version's text and the suggested text. */
  suggestion: { before: string; after: string } | null;
};

/** What the review screen tells approvers about a document change affecting this unit (spec 7.13). */
export async function driftReviewInfo(wsId: string, unit: UnitRow): Promise<DriftReviewInfo | null> {
  const change = unit.sourceChange;
  if (!change || unit.status === "retired") return null;
  const pending = sourceChangePending(unit);
  const draftWarning = !unit.published && change.unitVersion === unit.version;
  if (!pending && !draftWarning) return null;
  const store = getStore();
  const [alert, source] = await Promise.all([
    store.get<DriftAlert>(ws(wsId).driftAlert(change.alertId)),
    store.get<Source>(ws(wsId).source(change.sourceId)),
  ]);
  const outcome = alert?.outcomes.find((o) => o.unitId === unit.id && o.kind === "suggested" && o.suggestion);
  return {
    alertId: change.alertId,
    sourceTitle: source?.title ?? change.sourceId,
    fromVersion: change.fromVersion,
    toVersion: change.toVersion,
    pending,
    reflects: reflectsSourceChange(unit, unit.version),
    needsConfirm: needsSourceChangeConfirmation(unit),
    suggestion: outcome?.suggestion ? { before: unitText(unit), after: unitText(outcome.suggestion) } : null,
  };
}
