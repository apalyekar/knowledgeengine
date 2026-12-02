import type { Section } from "@/lib/domain/schemas";

/** A section of the old version and its counterpart in the new version. */
export type SectionPair = { before: Section; after: Section; changed: boolean };

export type SectionDiff = {
  /** Every matched pair, in the new version's order. */
  pairs: SectionPair[];
  /** Ids of old sections whose text changed. */
  changed: string[];
  /** Ids of new sections with no old counterpart. */
  added: string[];
  /** Ids of old sections with no new counterpart. */
  removed: string[];
};

/** Two unmatched sections are paired when their word overlap reaches this share. */
export const SIMILARITY_MIN = 0.5;

const normHeading = (h: string) => h.toLowerCase().replace(/\s+/g, " ").trim();
const wordSet = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}$%]+/gu) ?? []);

/** Jaccard overlap of the words of two texts, 0 to 1. */
export function similarity(a: string, b: string): number {
  const wa = wordSet(a);
  const wb = wordSet(b);
  if (wa.size === 0 && wb.size === 0) return 1;
  let both = 0;
  for (const w of wa) if (wb.has(w)) both++;
  return both / (wa.size + wb.size - both);
}

/**
 * Matches the sections of two versions of one source. Section ids are positions (s1 to sN), so an id only
 * matches when its heading also matches. Then sections are paired by heading, and whatever is left by text
 * similarity, best pair first. A pair whose hashes differ is a changed section.
 */
export function pairSections(a: Section[], b: Section[]): SectionDiff {
  const pairs = new Map<string, SectionPair>();
  const freeA = new Map(a.map((s) => [s.id, s]));
  const freeB = new Map(b.map((s) => [s.id, s]));
  const take = (x: Section, y: Section) => {
    pairs.set(y.id, { before: x, after: y, changed: x.hash !== y.hash });
    freeA.delete(x.id);
    freeB.delete(y.id);
  };

  // 1. Same id and same heading.
  for (const y of b) {
    const x = freeA.get(y.id);
    if (x && normHeading(x.heading) === normHeading(y.heading)) take(x, y);
  }
  // 2. Same heading or same text anywhere (a section that moved).
  for (const y of [...freeB.values()]) {
    const x =
      [...freeA.values()].find((s) => s.hash === y.hash) ??
      [...freeA.values()].find((s) => normHeading(s.heading) === normHeading(y.heading));
    if (x) take(x, y);
  }
  // 3. Text similarity, best pair first.
  const scored: { x: Section; y: Section; score: number }[] = [];
  for (const x of freeA.values()) {
    for (const y of freeB.values()) {
      const score = similarity(`${x.heading}\n${x.text}`, `${y.heading}\n${y.text}`);
      if (score >= SIMILARITY_MIN) scored.push({ x, y, score });
    }
  }
  scored.sort((p, q) => q.score - p.score || p.x.id.localeCompare(q.x.id));
  for (const { x, y } of scored) if (freeA.has(x.id) && freeB.has(y.id)) take(x, y);

  const ordered = b.flatMap((y) => pairs.get(y.id) ?? []);
  return {
    pairs: ordered,
    changed: ordered.filter((p) => p.changed).map((p) => p.before.id),
    added: b.filter((s) => freeB.has(s.id)).map((s) => s.id),
    removed: a.filter((s) => freeA.has(s.id)).map((s) => s.id),
  };
}

/** Spec interface: changed (old ids), added (new ids) and removed (old ids) sections between two versions. */
export function diffSections(a: Section[], b: Section[]): { changed: string[]; added: string[]; removed: string[] } {
  const { changed, added, removed } = pairSections(a, b);
  return { changed, added, removed };
}

/** What a document change touches: the section diff, and the old sections (ids and hashes) that changed or went. */
export type DriftScope = { diff: SectionDiff; touched: Set<string>; touchedHashes: Set<string> };

/** The scope of a change from `before` to `after`. Shared by the drift run and its read only preview. */
export function driftScope(before: Section[], after: Section[]): DriftScope {
  const diff = pairSections(before, after);
  const touched = new Set([...diff.changed, ...diff.removed]);
  return { diff, touched, touchedHashes: new Set(before.filter((s) => touched.has(s.id)).map((s) => s.hash)) };
}

/** True when a unit refers to a changed or removed section of the old version, by id or by section hash. */
export function refersToTouched(scope: DriftScope, sourceId: string, fromVersion: number, u: { sourceRefs: { sourceId: string; sourceVersion: number; sectionId: string; sectionHash: string }[] }): boolean {
  return u.sourceRefs.some(
    (r) => r.sourceId === sourceId && (scope.touchedHashes.has(r.sectionHash) || (r.sourceVersion === fromVersion && scope.touched.has(r.sectionId))),
  );
}

/** A changed, added or removed section as the screens show it. */
export type SectionChange = { kind: "changed" | "added" | "removed"; heading: string; before: string; after: string };

/** The section changes to show for a diff: changed pairs in the new order, then added, then removed sections. */
export function sectionChanges(before: Section[], after: Section[], diff: SectionDiff): SectionChange[] {
  const body = (s: Section) => s.text.replace(/^#{1,6}\s+.*(\r?\n)+/, "").trim();
  const out: SectionChange[] = [];
  for (const pr of diff.pairs) if (pr.changed) out.push({ kind: "changed", heading: pr.after.heading, before: body(pr.before), after: body(pr.after) });
  for (const id of diff.added) {
    const s = after.find((x) => x.id === id)!;
    out.push({ kind: "added", heading: s.heading, before: "", after: body(s) });
  }
  for (const id of diff.removed) {
    const s = before.find((x) => x.id === id)!;
    out.push({ kind: "removed", heading: s.heading, before: body(s), after: "" });
  }
  return out;
}
