import { AUDIT_LABELS } from "@/lib/copy/studio";
import { actionLabel } from "@/lib/platform/labels";
import type { ActivityRow, VersionRow } from "./data";

export type HistoryStatus = "current" | "published" | "previous";
export type HistoryGroup = { version: number; status: HistoryStatus; createdAt: string; changeSummary: string; events: ActivityRow[] };
export type History = { groups: HistoryGroup[]; other: ActivityRow[] };

/** A plain label for an audit action, with a readable fallback for actions without one (decision log 2026-12-01). */
export const historyLabel = (action: string): string => AUDIT_LABELS[action] ?? actionLabel(action);

/**
 * The unit's History: one group per version, newest first, each with the audit events about it in time order.
 * An event goes to the version its payload names; otherwise to the newest version created at or before it. An
 * event that fits no version (its version is unknown, or it came before the first one) goes to "Other activity".
 * Presentation only: uses the versions and events the unit page already loads.
 */
export function buildHistory(
  versions: readonly Pick<VersionRow, "version" | "createdAt" | "changeSummary">[],
  activity: readonly ActivityRow[],
  unit: { version: number; publishedVersion: number | null; createdAt?: string; updatedAt?: string; publishedAt?: string | null },
): History {
  const byVersion = new Map<number, HistoryGroup>();
  // Ingest and the seed write no version documents, so the current and published versions always get a group
  // from the unit itself (decision log 2026-12-01).
  const all = [...versions];
  const has = (v: number) => all.some((x) => x.version === v);
  if (unit.publishedVersion !== null && !has(unit.publishedVersion)) {
    all.push({ version: unit.publishedVersion, createdAt: unit.publishedAt ?? unit.createdAt ?? "", changeSummary: "" });
  }
  if (!has(unit.version)) {
    all.push({ version: unit.version, createdAt: (unit.version === 1 ? unit.createdAt : unit.updatedAt) ?? unit.createdAt ?? "", changeSummary: "" });
  }
  const sorted = all.sort((a, b) => b.version - a.version);
  for (const v of sorted) {
    const status: HistoryStatus = v.version === unit.publishedVersion ? "published" : v.version === unit.version ? "current" : "previous";
    byVersion.set(v.version, { version: v.version, status, createdAt: v.createdAt, changeSummary: v.changeSummary, events: [] });
  }
  const other: ActivityRow[] = [];
  const byTime = [...sorted].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const e of [...activity].sort((a, b) => a.at.localeCompare(b.at))) {
    const named = e.version !== undefined ? byVersion.get(e.version) : undefined;
    const timed = e.version === undefined ? byTime.find((v) => v.createdAt <= e.at) : undefined;
    const group = named ?? (timed ? byVersion.get(timed.version) : undefined);
    if (group) group.events.push(e);
    else other.push(e);
  }
  return { groups: [...byVersion.values()], other };
}
