import { can } from "@/lib/auth/permissions";
import type { Role } from "@/lib/auth/personas";
import { STAGE_LABELS } from "@/lib/copy/governance";
import { REVIEW_SCREEN } from "@/lib/copy/studio";
import { STAGE_ACTION } from "@/lib/governance/reviews";
import type { UnitDetail } from "@/lib/studio/data";

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

type Viewer = { personaId: string; role: Role };

/**
 * Why this viewer can't decide the current stage now, or null when they can. Mirrors the server rules in
 * lib/governance/reviews.ts, so the decision panel is disabled with a plain reason before anyone submits.
 */
export function decisionBlock(detail: Pick<UnitDetail, "unit" | "stage" | "stages" | "reviews" | "versions">, viewer: Viewer): string | null {
  const { unit, stage, reviews } = detail;
  if (unit.status !== "in_review" || !stage) return REVIEW_SCREEN.notInReview;
  if (!can(viewer.role, STAGE_ACTION[stage])) return REVIEW_SCREEN.notYourStage(lower(STAGE_LABELS[stage]));
  const author = detail.versions.find((v) => v.version === unit.version)?.createdBy;
  if (reviews[stage]?.requestedBy === viewer.personaId || author === viewer.personaId) return REVIEW_SCREEN.ownWork;
  // One person decides at most one stage of a version. Each demo persona holds one approval permission, so only
  // the owner can meet this.
  if (detail.stages.some((s) => s !== stage && reviews[s]?.decidedBy === viewer.personaId)) return REVIEW_SCREEN.oneStagePerPerson;
  return null;
}
