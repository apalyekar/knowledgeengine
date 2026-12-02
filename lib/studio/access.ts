import { canAny, type Action } from "@/lib/auth/permissions";
import type { Role } from "@/lib/auth/personas";

/** Roles that may open the unit editor: they edit drafts, accept suggestions or approve (spec 6.1). */
export const UNIT_ACCESS: readonly Action[] = ["editDraft", "acceptSuggestion", "approvePeer", "approveLegal", "approveClinical"];

export const canOpenEditor = (role: Role) => canAny(role, UNIT_ACCESS);

/**
 * Where a link to a unit should go for this role: the editor for roles that edit or review, otherwise the read
 * only Knowledge library page, so no role follows a link into a screen it cannot open.
 */
export function unitHref(role: Role, unitId: string): string {
  const id = encodeURIComponent(unitId);
  return canOpenEditor(role) ? `/studio/units/${id}` : `/studio/library/${id}`;
}
