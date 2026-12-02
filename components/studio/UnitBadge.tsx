import { StatusPill, type StatusTone } from "@/components/status/StatusPill";
import { REVIEW_BADGES, STUDIO_COMMON, UNIT_BADGES } from "@/lib/copy/studio";
import type { Unit } from "@/lib/domain/schemas";
import type { ReviewStatus } from "@/lib/drift/serving";
import { servingBadge, unitBadge, type Stage } from "@/lib/studio/status";

type BadgeUnit = Pick<Unit, "status" | "servingState" | "published" | "version" | "offline">;

/** Working copy status: retired (or merged) always wins over the serving state. */
export function UnitBadge({ unit, stage, merged = false }: { unit: BadgeUnit; stage?: Stage | null; merged?: boolean }) {
  const b = unitBadge(unit, stage, merged);
  return <StatusPill tone={b.tone} label={b.label} />;
}

/** What channels serve, for library rows. Retired or merged wins here too. */
export function ServingBadge({ unit, merged = false }: { unit: BadgeUnit; merged?: boolean }) {
  const b = servingBadge(unit, merged);
  return <StatusPill tone={b.tone} label={b.label} />;
}

/** Shown beside a working copy badge when the published copy is offline, so the serving state is never hidden. */
export function OfflinePill({ unit }: { unit: Pick<Unit, "offline" | "status"> }) {
  if (!unit.offline || unit.status === "retired") return null;
  return <StatusPill tone="warning" label={UNIT_BADGES.offline} />;
}

/** Small neutral label for AI output (spec 8.0: marked with a label and tooltip, never with color). */
export function AiLabel({ translated = false }: { translated?: boolean }) {
  const label = translated ? STUDIO_COMMON.aiTranslated : STUDIO_COMMON.aiDraft;
  const tip = translated ? STUDIO_COMMON.aiTranslatedTooltip : STUDIO_COMMON.aiDraftTooltip;
  return (
    <span
      title={tip}
      className="inline-flex h-6 items-center rounded-md border border-line bg-surface px-2 text-caption font-semibold text-ink-secondary"
    >
      {label}
      <span className="sr-only">. {tip}</span>
    </span>
  );
}

const REVIEW_TONES = {
  current: "success",
  due_soon: "info",
  overdue: "stale",
  urgent: "danger",
  offline_review: "warning",
  offline_expired: "warning",
} as const satisfies Record<ReviewStatus, StatusTone>;

/** Review date status (decision log 2026-12-01). Nothing is shown for a current unit unless `showCurrent`. */
export function ReviewPill({ status, showCurrent = false }: { status: ReviewStatus | null; showCurrent?: boolean }) {
  if (!status || (status === "current" && !showCurrent)) return null;
  return <StatusPill tone={REVIEW_TONES[status]} label={REVIEW_BADGES[status]} />;
}
