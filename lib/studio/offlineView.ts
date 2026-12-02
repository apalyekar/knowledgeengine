import type { Role } from "@/lib/auth/personas";
import { personaById } from "@/lib/auth/personas";
import { LANGUAGE_LABELS } from "@/lib/copy/studio";
import type { Unit } from "@/lib/domain/schemas";
import { canChangeOnline, MIN_OFFLINE_REASON } from "@/lib/governance/offline";

type UnitRow = Unit & { id: string };

/** Props for the Take offline control, or null when this role may not change it or nothing is published. */
export function offlineControlProps(role: Role, unit: UnitRow, variants: UnitRow[], readOnly: boolean, safetyScriptId?: string) {
  if (unit.status === "retired" || !unit.published || !canChangeOnline(role, unit)) return null;
  const variant = variants.find((v) => v.published !== null && v.status !== "retired");
  return {
    unitId: unit.id,
    offline: unit.offline ? { by: personaById(unit.offline.by)?.name ?? unit.offline.by, reason: unit.offline.reason } : null,
    variantLanguage: variant ? LANGUAGE_LABELS[variant.language] : null,
    // Only the governed crisis safety script (policy categoryMap.safety) and its variant: urgent answers fall
    // back to the built in crisis message while it is offline.
    safety: !!safetyScriptId && (unit.id === safetyScriptId || variants.some((v) => v.id === safetyScriptId)),
    variantOffline: !unit.offline && variant?.offline ? LANGUAGE_LABELS[variant.language] : null,
    readOnly,
    minReason: MIN_OFFLINE_REASON,
  };
}
