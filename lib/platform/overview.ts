import "server-only";
import { ws, usagePath } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { DriftAlert, Trace, Unit } from "@/lib/domain/schemas";
import { loadReviewContext, unitReviewView } from "@/lib/studio/reviewView";
import { dayKey, globalDailyCap, workspaceDailyCap, type UsageDoc } from "@/lib/workspace/usage";
import { isPresenter } from "@/lib/workspace/workspace";

export type TraceRow = Pick<Trace, "decision" | "createdAt" | "totalMs" | "estCostUsd" | "sample">;

export type AnswerStats = {
  questions: number;
  answered: number;
  abstained: number;
  /** Share of questions with no approved answer, 0 to 1; null with no questions. */
  abstainRate: number | null;
  /** Nearest rank 95th percentile of total answer time in ms; null with no timed answers. */
  p95Ms: number | null;
  /** Answers with a recorded total time, the base of the percentile. */
  timed: number;
  /** Sum of the per answer generation cost estimates, in US dollars. */
  estCostUsd: number;
};

/** Nearest rank percentile: the smallest value with at least p percent of values at or below it. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

/**
 * Today's answer figures from the workspace's traces. Today is the current UTC day, as for the AI caps. The seed's
 * sample traces are not answers given in this workspace and never count.
 */
export function answerStats(traces: readonly TraceRow[], now: Date = new Date()): AnswerStats {
  const day = dayKey(now);
  const today = traces.filter((t) => !t.sample && typeof t.createdAt === "string" && t.createdAt.slice(0, 10) === day);
  const abstained = today.filter((t) => t.decision === "abstained").length;
  const times = today.map((t) => t.totalMs).filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms));
  const cost = today.reduce((sum, t) => sum + (Number.isFinite(t.estCostUsd) ? t.estCostUsd : 0), 0);
  return {
    questions: today.length,
    answered: today.length - abstained,
    abstained,
    abstainRate: today.length === 0 ? null : abstained / today.length,
    p95Ms: percentile(times, 95),
    timed: times.length,
    estCostUsd: Math.round(cost * 1e6) / 1e6,
  };
}

export type Overview = AnswerStats & {
  openDriftAlerts: number;
  /** Published units whose review or expiry date is within 30 days or already past. */
  dueForReview: number;
  usage: { workspace: number; workspaceCap: number; global: number; globalCap: number; presenter: boolean };
};

/** Every Overview tile for one workspace (spec 7.16, 7.3): traces, open drift alerts and AI usage today. */
export async function loadOverview(wsId: string, now: Date = new Date()): Promise<Overview> {
  const store = getStore();
  const day = dayKey(now);
  const [traces, openAlerts, wsUsage, globalUsage, units] = await Promise.all([
    store.list<TraceRow>(ws(wsId).traces()),
    store.list<Pick<DriftAlert, "status">>(ws(wsId).drift(), [["status", "==", "open"]]),
    store.get<UsageDoc>(usagePath(`${day}_${wsId}`)),
    store.get<UsageDoc>(usagePath(day)),
    store.list<Unit>(ws(wsId).units()),
  ]);
  const reviewCtx = await loadReviewContext(wsId, units);
  const dueForReview = units.filter((u) => {
    const status = unitReviewView(u, reviewCtx, now).status;
    return status !== null && status !== "current";
  }).length;
  return {
    ...answerStats(traces, now),
    openDriftAlerts: openAlerts.length,
    dueForReview,
    usage: {
      workspace: wsUsage?.calls ?? 0,
      workspaceCap: workspaceDailyCap(),
      global: globalUsage?.calls ?? 0,
      globalCap: globalDailyCap(),
      presenter: isPresenter(wsId),
    },
  };
}
