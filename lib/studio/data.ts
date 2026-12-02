/**
 * Server side reads for the Studio screens. Screens are Server Components that call these directly with the
 * workspace id resolved by the proxy; every write still goes through the internal API routes.
 */
import { can } from "@/lib/auth/permissions";
import { personaById, type Role } from "@/lib/auth/personas";
import { checkRunId } from "@/lib/checks";
import { STUDIO_COMMON } from "@/lib/copy/studio";
import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type {
  AuditEvent,
  CheckRun,
  Edge,
  Intent,
  Review,
  Source,
  SourceVersion,
  Unit,
  UnitVersion,
} from "@/lib/domain/schemas";
import { recommendCanonical } from "@/lib/governance/merge";
import { readReviews, requiredStages, STAGE_ACTION } from "@/lib/governance/reviews";
import { currentResolution, type ConflictRecord } from "@/lib/governance/workflow";
import type { JobDoc } from "@/lib/pipeline/ingest";
import { CHECK_ORDER, parseDuplicateEvidence, presentCheck, type CheckKey, type PresentedCheck } from "./checks";
import { currentStage, type Stage } from "./status";

export type UnitRow = Unit & { id: string };
export type SourceRow = Source & { id: string };
type Counts = { pass: number; warn: number; fail: number };

/** Large vectors are not needed by any screen, so they are dropped before data reaches a client component. */
function lean(u: UnitRow): UnitRow {
  return {
    ...u,
    draftEmbedding: null,
    published: u.published ? { ...u.published, embedding: [] } : null,
  };
}

export const personaLabel = (id: string | null | undefined) =>
  (id && personaById(id)?.name) || STUDIO_COMMON.unknownPerson;

export async function listUnits(wsId: string): Promise<UnitRow[]> {
  const rows = await getStore().list<Unit>(ws(wsId).units());
  return rows.map(lean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function listSourceRows(wsId: string): Promise<SourceRow[]> {
  const rows = await getStore().list<Source>(ws(wsId).sources());
  return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function sourceTitles(wsId: string): Promise<Record<string, string>> {
  const rows = await getStore().list<Source>(ws(wsId).sources());
  return Object.fromEntries(rows.map((s) => [s.id, s.title]));
}

/** The check run saved for a unit's current version, if any. */
export async function checkRunFor(wsId: string, unit: Pick<UnitRow, "id" | "version">): Promise<CheckRun | null> {
  return getStore().get<CheckRun>(ws(wsId).check(checkRunId(unit.id, unit.version)));
}

const usesSource = (u: Unit, sourceId: string) => u.sourceRefs.some((r) => r.sourceId === sourceId);

/** Per check counts across units, and the number of units with any failing or warning check. */
function aggregate(runs: (CheckRun | null)[]) {
  const byCheck = Object.fromEntries(CHECK_ORDER.map((c) => [c, { pass: 0, warn: 0, fail: 0 }])) as Record<CheckKey, Counts>;
  let fails = 0;
  let warns = 0;
  for (const run of runs) {
    if (!run) continue;
    for (const r of run.results) {
      const c = byCheck[r.check as CheckKey];
      if (c) c[r.status] += 1;
    }
    if (run.results.some((r) => r.status === "fail")) fails += 1;
    else if (run.results.some((r) => r.status === "warn")) warns += 1;
  }
  return { byCheck, fails, warns, checked: runs.filter(Boolean).length };
}

export type SourceListItem = SourceRow & { unitCount: number; checked: number; fails: number; warns: number };

export async function listSources(wsId: string): Promise<SourceListItem[]> {
  const [sources, units] = await Promise.all([listSourceRows(wsId), listUnits(wsId)]);
  const live = units.filter((u) => u.status !== "retired");
  const runs = new Map<string, CheckRun | null>();
  await Promise.all(live.map(async (u) => runs.set(u.id, await checkRunFor(wsId, u))));
  return sources.map((s) => {
    const own = live.filter((u) => usesSource(u, s.id));
    const agg = aggregate(own.map((u) => runs.get(u.id) ?? null));
    return { ...s, unitCount: own.length, checked: agg.checked, fails: agg.fails, warns: agg.warns };
  });
}

export type Readiness = {
  byCheck: Record<CheckKey, Counts>;
  checked: number;
  /** Units whose current checks have a failure, or a warning and no failure. */
  fails: number;
  warns: number;
  masked: number | null;
};

/**
 * A check on a unit's current version that failed or warned, for the document page. A duplicate names the other
 * unit by title (never by id in what is shown) with its similarity, whether the facts conflict, whether Legal or
 * Clinical already chose, and what the pair holds, so the page can say who may merge.
 */
export type UnitIssue = {
  unitId: string;
  unitTitle: string;
  language: Unit["language"];
  check: string;
  status: "fail" | "warn";
  detail: string;
  duplicate?: {
    otherId: string;
    otherTitle: string;
    similarity: number;
    conflicting: boolean;
    resolved: boolean;
    pair: Pick<Unit, "type" | "regulatedClass">[];
  };
};

export type SourceDetail = {
  source: SourceRow;
  version: SourceVersion | null;
  units: (UnitRow & { stage: Stage | null; failing: string[]; issues: UnitIssue[]; spanish: UnitRow | null })[];
  /**
   * Issues that need someone to act, one per check per unit, on units that are not retired and not serving their
   * current version unchanged. A duplicate pair is listed once, and a duplicate of a unit that was since retired
   * or merged is left out, since there is nothing to merge any more.
   */
  attention: UnitIssue[];
  readiness: Readiness;
  /** Unit ids by section id of the current version. */
  sectionUnits: Record<string, { id: string; title: string }[]>;
};

export async function getSourceDetail(wsId: string, sourceId: string): Promise<SourceDetail | null> {
  const store = getStore();
  const source = await store.get<Source>(ws(wsId).source(sourceId));
  if (!source) return null;
  const version =
    source.currentVersion > 0 ? await store.get<SourceVersion>(ws(wsId).sourceVersion(sourceId, source.currentVersion)) : null;
  const everyUnit = await listUnits(wsId);
  const byId = new Map(everyUnit.map((u) => [u.id, u]));
  const all = everyUnit.filter((u) => usesSource(u, sourceId) && u.status !== "retired");
  const runs = new Map<string, CheckRun | null>();
  await Promise.all(all.map(async (u) => runs.set(u.id, await checkRunFor(wsId, u))));
  const agg = aggregate(all.map((u) => runs.get(u.id) ?? null));

  const issuesOf = async (u: UnitRow): Promise<UnitIssue[]> => {
    const out: UnitIssue[] = [];
    for (const r of runs.get(u.id)?.results ?? []) {
      if (r.status === "pass") continue;
      const issue: UnitIssue = { unitId: u.id, unitTitle: u.title, language: u.language, check: r.check, status: r.status, detail: r.detail };
      if (r.check === "duplicates") {
        const ev = parseDuplicateEvidence(r.evidence);
        const other = ev ? byId.get(ev.otherUnitId) : undefined;
        // The other unit was retired or merged since: nothing is left to merge.
        if (ev && (!other || other.status === "retired")) continue;
        if (ev && other) {
          const conflicting = ev.difference === "conflicting_facts";
          issue.duplicate = {
            otherId: other.id,
            otherTitle: other.title,
            similarity: Math.round(ev.cosine * 100),
            conflicting,
            resolved: conflicting ? (await currentResolution(wsId, u, other)) !== null : false,
            pair: [
              { type: u.type, regulatedClass: u.regulatedClass },
              { type: other.type, regulatedClass: other.regulatedClass },
            ],
          };
        }
      }
      out.push(issue);
    }
    return out;
  };
  const issuesById = new Map<string, UnitIssue[]>();
  await Promise.all(all.map(async (u) => issuesById.set(u.id, await issuesOf(u))));
  const serving = (u: UnitRow) => u.status === "approved" && u.published?.version === u.version;
  const pairs = new Set<string>();
  const attention = all
    .filter((u) => !serving(u))
    .sort((a, b) => (a.language === b.language ? 0 : a.language === "en" ? -1 : 1))
    .flatMap((u) => issuesById.get(u.id) ?? [])
    .filter((i) => {
      if (!i.duplicate) return true;
      const key = [i.unitId, i.duplicate.otherId].sort().join("|");
      if (pairs.has(key)) return false;
      pairs.add(key);
      return true;
    });

  const units = await Promise.all(
    all
      .filter((u) => u.language === "en")
      .map(async (u) => {
        const stages = requiredStages(u);
        const stage = u.status === "in_review" ? currentStage(stages, await readReviews(store, wsId, u.id, u.version, stages)) : null;
        const failing = (runs.get(u.id)?.results ?? []).filter((r) => r.status === "fail").map((r) => r.check);
        const spanish = all.find((o) => o.variantGroupId === u.variantGroupId && o.language === "es") ?? null;
        const issues = [...(issuesById.get(u.id) ?? []), ...(spanish ? (issuesById.get(spanish.id) ?? []) : [])];
        return { ...u, stage, failing, issues, spanish };
      }),
  );

  const sectionUnits: SourceDetail["sectionUnits"] = {};
  for (const u of all.filter((x) => x.language === "en")) {
    for (const ref of u.sourceRefs) {
      if (ref.sourceId !== sourceId || ref.sourceVersion !== source.currentVersion) continue;
      const list = (sectionUnits[ref.sectionId] ??= []);
      if (!list.some((x) => x.id === u.id)) list.push({ id: u.id, title: u.title });
    }
  }

  return {
    source: { ...source, id: sourceId },
    version,
    units,
    attention,
    readiness: {
      byCheck: agg.byCheck,
      checked: agg.checked,
      fails: agg.fails,
      warns: agg.warns,
      masked: version ? version.phiFindings.reduce((n, f) => n + f.count, 0) : null,
    },
    sectionUnits,
  };
}

/** Readiness counts for one source, for the ingest step list. */
export async function sourceReadiness(wsId: string, sourceId: string): Promise<Readiness | null> {
  const detail = await getSourceDetail(wsId, sourceId);
  return detail ? detail.readiness : null;
}

export type VersionRow = UnitVersion & { id: string };
export type EdgeRow = { id: string; type: Edge["type"]; direction: "out" | "in"; other: { id: string; title: string } | null };
export type Excerpt = { sourceId: string; sourceTitle: string; sectionId: string; heading: string; text: string };
export type ActivityRow = {
  id: string;
  action: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  at: string;
  comment?: string;
  /** The unit version the event names in its payload, when it names one (for the History panel). */
  version?: number;
};
export type DuplicatePanel = {
  other: UnitRow;
  difference: "wording_only" | "conflicting_facts";
  cosine: number;
  recommendedId: string;
  resolution: ConflictRecord | null;
};

export type UnitDetail = {
  unit: UnitRow;
  stages: Stage[];
  stage: Stage | null;
  reviews: Partial<Record<Stage, Review>>;
  checkRun: CheckRun | null;
  checks: PresentedCheck[];
  versions: VersionRow[];
  edges: EdgeRow[];
  variants: UnitRow[];
  english: UnitRow | null;
  intents: { id: string; label: string }[];
  excerpts: Excerpt[];
  activity: ActivityRow[];
  duplicate: DuplicatePanel | null;
};

/** The version an audit event is about, from its payload: the version after, the published version, or the version before. */
function versionOf(e: AuditEvent): number | undefined {
  const pick = (o: unknown, k: string) => {
    const v = o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined;
    return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : undefined;
  };
  return pick(e.after, "version") ?? pick(e.after, "publishedVersion") ?? pick(e.before, "version");
}

function commentOf(e: AuditEvent): string | undefined {
  const after = e.after as { comment?: unknown; reason?: unknown; rationale?: unknown } | null;
  const c = after?.comment ?? after?.rationale ?? after?.reason;
  return typeof c === "string" && c ? c : undefined;
}

export async function getUnitDetail(wsId: string, unitId: string): Promise<UnitDetail | null> {
  const store = getStore();
  const p = ws(wsId);
  const raw = await store.get<Unit>(p.unit(unitId));
  if (!raw) return null;
  const unit = lean({ ...raw, id: unitId });
  const stages = requiredStages(unit);
  const [reviews, checkRun, versions, out, inc, events, allUnits, sources] = await Promise.all([
    readReviews(store, wsId, unitId, unit.version, stages),
    checkRunFor(wsId, unit),
    store.list<UnitVersion>(p.unitVersions(unitId)),
    store.list<Edge>(p.edges(), [["from", "==", unitId]]),
    store.list<Edge>(p.edges(), [["to", "==", unitId]]),
    store.list<AuditEvent>(p.audit(), [["targetId", "==", unitId]]),
    listUnits(wsId),
    store.list<Source>(p.sources()),
  ]);
  const byId = new Map(allUnits.map((u) => [u.id, u]));
  const titles = {
    sources: Object.fromEntries(sources.map((s) => [s.id, s.title])),
    units: Object.fromEntries(allUnits.map((u) => [u.id, u.title])),
  };

  const intents = await Promise.all(
    unit.intentIds.map(async (id) => ({ id, label: (await store.get<Intent>(p.intent(id)))?.label ?? id })),
  );

  const versionCache = new Map<string, SourceVersion | null>();
  const excerpts: Excerpt[] = [];
  for (const ref of unit.sourceRefs) {
    const key = `${ref.sourceId}|${ref.sourceVersion}`;
    if (!versionCache.has(key)) versionCache.set(key, await store.get<SourceVersion>(p.sourceVersion(ref.sourceId, ref.sourceVersion)));
    const section = versionCache.get(key)?.sections.find((s) => s.id === ref.sectionId);
    if (!section || excerpts.some((e) => e.sourceId === ref.sourceId && e.sectionId === ref.sectionId)) continue;
    excerpts.push({
      sourceId: ref.sourceId,
      sourceTitle: titles.sources[ref.sourceId] ?? STUDIO_COMMON.unknownPerson,
      sectionId: ref.sectionId,
      heading: section.heading,
      text: section.text,
    });
  }

  const edgeRow = (e: Edge & { id: string }, direction: "out" | "in"): EdgeRow => {
    const otherId = direction === "out" ? e.to : e.from;
    const other = byId.get(otherId);
    return { id: e.id, type: e.type, direction, other: other ? { id: other.id, title: other.title } : null };
  };

  const duplicateEv = parseDuplicateEvidence(checkRun?.results.find((r) => r.check === "duplicates")?.evidence);
  let duplicate: DuplicatePanel | null = null;
  const other = duplicateEv ? byId.get(duplicateEv.otherUnitId) : undefined;
  if (duplicateEv && other && other.status !== "retired" && unit.status !== "retired") {
    duplicate = {
      other,
      difference: duplicateEv.difference,
      cosine: duplicateEv.cosine,
      recommendedId: await recommendCanonical(wsId, unit.id, other.id),
      resolution: await currentResolution(wsId, unit, other),
    };
  }

  return {
    unit,
    stages,
    stage: currentStage(stages, reviews),
    reviews,
    checkRun,
    checks: checkRun ? checkRun.results.map((r) => presentCheck(r, titles)) : [],
    versions: versions.sort((a, b) => b.version - a.version),
    edges: [...out.map((e) => edgeRow(e, "out")), ...inc.map((e) => edgeRow(e, "in"))],
    variants: allUnits.filter((u) => u.variantGroupId === unit.variantGroupId && u.id !== unit.id),
    english: unit.translationOf ? (byId.get(unit.translationOf) ?? null) : null,
    intents,
    excerpts,
    activity: events
      .filter((e) => e.targetType === "unit")
      .sort((a, b) => b.at.localeCompare(a.at))
      .map((e) => ({
        id: e.id,
        action: e.action,
        actorId: e.actorId,
        actorName: personaLabel(e.actorId),
        actorRole: e.actorRole,
        at: e.at,
        comment: commentOf(e),
        ...(versionOf(e) ? { version: versionOf(e) } : {}),
      })),
    duplicate,
  };
}

export type QueueItem = UnitRow & { stage: Stage; requestedBy: string };

/**
 * Units waiting for a decision the role may take: in review, with the current stage's approval permission.
 * Also returns approved units the role may publish (it holds the final stage's permission).
 */
export async function reviewQueue(wsId: string, role: Role): Promise<{ waiting: QueueItem[]; publishable: QueueItem[] }> {
  const store = getStore();
  const units = (await listUnits(wsId)).filter((u) => u.status === "in_review" || u.status === "approved");
  const waiting: QueueItem[] = [];
  const publishable: QueueItem[] = [];
  for (const u of units) {
    const stages = requiredStages(u);
    if (u.status === "approved") {
      if (u.published?.version === u.version) continue;
      const last = stages[stages.length - 1];
      if (!can(role, STAGE_ACTION[last]) || !can(role, "publish")) continue;
      const reviews = await readReviews(store, wsId, u.id, u.version, stages);
      publishable.push({ ...u, stage: last, requestedBy: reviews[stages[0]]?.requestedBy ?? u.ownerId });
      continue;
    }
    const reviews = await readReviews(store, wsId, u.id, u.version, stages);
    const stage = currentStage(stages, reviews);
    if (!stage || !can(role, STAGE_ACTION[stage])) continue;
    waiting.push({ ...u, stage, requestedBy: reviews[stage]?.requestedBy ?? u.ownerId });
  }
  const byWait = (a: QueueItem, b: QueueItem) => a.updatedAt.localeCompare(b.updatedAt);
  return { waiting: waiting.sort(byWait), publishable: publishable.sort(byWait) };
}

/** Same threshold as the ingest job routes: a running job silent this long is treated as dropped. */
const JOB_STALE_MS = 90_000;

/** The job fields the upload list and its resumable rule use. */
const RECENT_JOB_FIELDS = ["fileName", "sourceId", "steps", "status", "gcsUri", "interrupted", "updatedAt", "createdAt"] as const;
type RecentJobDoc = Pick<JobDoc, (typeof RECENT_JOB_FIELDS)[number] | "id">;

/**
 * Recent ingest jobs, newest first, with the same resumable rule as the job route. Reads only the newest
 * `limit` jobs, and only the fields shown (orderBy on one field, so no composite index).
 */
export async function recentJobs(wsId: string, limit = 10) {
  const rows = await getStore().list<RecentJobDoc>(ws(wsId).ingestJobs(), [], ["createdAt", "desc"], limit, { select: RECENT_JOB_FIELDS });
  const now = Date.now();
  return rows
    .map((job) => {
      const stale = job.status === "running" && now - Date.parse(job.updatedAt) > JOB_STALE_MS;
      return {
        id: job.id,
        fileName: job.fileName,
        ...(job.sourceId ? { sourceId: job.sourceId } : {}),
        steps: job.steps.map((s) => ({ name: s.name, status: s.status, ...(s.detail ? { detail: s.detail } : {}) })),
        status: job.status,
        resumable: Boolean(job.gcsUri) && (job.interrupted || stale),
      };
    });
}

export async function listIntents(wsId: string): Promise<(Intent & { id: string })[]> {
  const rows = await getStore().list<Intent>(ws(wsId).intents());
  return rows.sort((a, b) => a.label.localeCompare(b.label));
}
