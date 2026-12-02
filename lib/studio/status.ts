import type { StatusTone } from "@/components/status/StatusPill";
import { SOURCE_BADGES, UNIT_BADGES } from "@/lib/copy/studio";
import type { Review, Source, Unit } from "@/lib/domain/schemas";

export type Badge = { tone: StatusTone; label: string };
export type Stage = Review["stage"];

type BadgeUnit = Pick<Unit, "status" | "servingState" | "published" | "version" | "offline">;

/**
 * The working copy's status. `status` always comes first: a retired unit keeps servingState "live" after a
 * merge, so retired must win over the serving state and never show as Live. An approved unit whose current
 * version is published shows its serving state.
 */
export function unitBadge(unit: BadgeUnit, stage?: Stage | null, merged = false): Badge {
  switch (unit.status) {
    case "retired":
      return { tone: "draft", label: merged ? UNIT_BADGES.merged : UNIT_BADGES.retired };
    case "draft":
      return { tone: "draft", label: UNIT_BADGES.draft };
    case "changes_requested":
      return { tone: "warning", label: UNIT_BADGES.changesRequested };
    case "in_review":
      if (stage === "legal") return { tone: "legal", label: UNIT_BADGES.awaitingLegal };
      if (stage === "clinical") return { tone: "clinical", label: UNIT_BADGES.awaitingClinical };
      return { tone: "info", label: UNIT_BADGES.inReview };
    case "approved":
      if (unit.published && unit.published.version === unit.version) return servingBadge(unit, merged);
      return { tone: "success", label: UNIT_BADGES.approved };
  }
}

/** What channels serve. Retired wins; otherwise Live or Stale for a published unit, null when nothing is served. */
export function servingBadge(unit: Pick<Unit, "status" | "servingState" | "published" | "offline">, merged = false): Badge {
  if (unit.status === "retired") return { tone: "draft", label: merged ? UNIT_BADGES.merged : UNIT_BADGES.retired };
  // Taken offline by an approver: nothing is served until it is brought back.
  if (unit.offline) return { tone: "warning", label: UNIT_BADGES.offline };
  if (!unit.published) return { tone: "draft", label: UNIT_BADGES.draft };
  return unit.servingState === "stale"
    ? { tone: "stale", label: UNIT_BADGES.stale }
    : { tone: "success", label: UNIT_BADGES.live };
}

/**
 * A source's badge. "Needs attention" is recorded when an ingest ends with a warning, usually from the readiness
 * checks; once every unit's current checks pass, the badge says Ready, so it never contradicts "All passing".
 */
export function sourceBadge(status: Source["status"], checks?: { checked: number; fails: number; warns: number }): Badge {
  if (status === "needs_attention" && checks && checks.checked > 0 && checks.fails === 0 && checks.warns === 0) {
    return sourceBadge("ready");
  }
  const tone: Record<Source["status"], StatusTone> = {
    ingesting: "info",
    needs_attention: "warning",
    ready: "success",
    retired: "draft",
  };
  return { tone: tone[status], label: SOURCE_BADGES[status] };
}

/**
 * Retired pieces that were merged into a canonical piece (listed in some piece's canonicalOf), so their badge
 * says Merged rather than Retired.
 */
export function mergedIds(units: readonly Pick<Unit, "canonicalOf">[]): Set<string> {
  return new Set(units.flatMap((u) => u.canonicalOf ?? []));
}

/** The first required stage that is not approved yet, or null when every stage is approved. */
export function currentStage(stages: Stage[], reviews: Partial<Record<Stage, Pick<Review, "decision">>>): Stage | null {
  return stages.find((s) => reviews[s]?.decision !== "approved") ?? null;
}

export type StageState = "done" | "current" | "upcoming" | "returned";

/**
 * Progress of each required stage: approved stages are done, a returned decision marks its stage, and the
 * first open stage of a unit in review is current. Everything after is upcoming.
 */
export function stageStates(
  stages: Stage[],
  reviews: Partial<Record<Stage, Pick<Review, "decision">>>,
  inReview: boolean,
): StageState[] {
  const out: StageState[] = [];
  let reached = false;
  for (const stage of stages) {
    const d = reviews[stage]?.decision;
    if (d === "approved") out.push("done");
    else if (!reached && (d === "changes_requested" || d === "rejected")) {
      out.push("returned");
      reached = true;
    } else if (!reached && inReview) {
      out.push("current");
      reached = true;
    } else out.push("upcoming");
  }
  return out;
}
