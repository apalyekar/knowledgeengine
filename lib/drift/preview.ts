import { ws } from "@/lib/db/paths";
import { getStore } from "@/lib/db/store";
import type { Source, SourceVersion, Unit } from "@/lib/domain/schemas";
import { assertPersona, ensureCan, type Actor } from "@/lib/governance/common";
import { pendingChange } from "./apply";
import { driftScope, refersToTouched, sectionChanges, type SectionChange } from "./diff";

/** Previews per minute per address: each one reads every unit and two document versions. */
export const PREVIEWS_PER_MINUTE = 30;

export type PreviewPiece = { id: string; title: string; language: Unit["language"]; publishedVersion: number | null };
export type DocumentChangePreview = {
  sourceId: string;
  sourceTitle: string;
  fromVersion: number;
  toVersion: number;
  sections: SectionChange[];
  pieces: PreviewPiece[];
};

/**
 * "Preview changes" for a saved newer version of a document: the changed sections and the pieces that Compare and
 * draft updates would flag, worked out with the same scope and mapping the drift run uses (driftScope,
 * refersToTouched). Read only: no AI calls and no writes (a refused role is audited, as everywhere). Null when
 * the document has no saved newer version to compare. Author or Admin.
 */
export async function previewDocumentChange(wsId: string, actor: Actor, sourceId: string): Promise<DocumentChangePreview | null> {
  assertPersona(actor);
  await ensureCan(wsId, actor, "simulateDrift", { type: "source", id: sourceId });
  const pending = await pendingChange(wsId, sourceId);
  if (!pending) return null;
  const store = getStore();
  const p = ws(wsId);
  const [source, before, after, units] = await Promise.all([
    store.get<Source>(p.source(sourceId)),
    store.get<SourceVersion>(p.sourceVersion(sourceId, pending.fromVersion)),
    store.get<SourceVersion>(p.sourceVersion(sourceId, pending.toVersion)),
    store.list<Unit>(p.units()),
  ]);
  if (!before || !after) return null;
  const scope = driftScope(before.sections, after.sections);
  const pieces = units
    .filter((u) => u.status !== "retired" && refersToTouched(scope, sourceId, pending.fromVersion, u))
    .sort((a, b) => (a.language === b.language ? a.title.localeCompare(b.title) : a.language === "en" ? -1 : 1))
    .map((u) => ({ id: u.id, title: u.published?.title ?? u.title, language: u.language, publishedVersion: u.published?.version ?? null }));
  return {
    sourceId,
    sourceTitle: source?.title ?? sourceId,
    fromVersion: pending.fromVersion,
    toVersion: pending.toVersion,
    sections: sectionChanges(before.sections, after.sections, scope.diff),
    pieces,
  };
}
