import { DRIFT_SCREEN } from "@/lib/copy/drift";
import { DIFF_COPY } from "@/lib/copy/studio";
import { diffText, type DiffPart } from "@/lib/studio/diff";
import type { SectionChange } from "@/lib/studio/drift";

const box = "whitespace-pre-wrap break-words rounded-md border border-line bg-canvas p-3 text-dense text-ink";
const REMOVED = "rounded-sm bg-danger-tint text-danger line-through decoration-1";
const ADDED = "rounded-sm bg-success-tint text-success underline decoration-1 underline-offset-2";

/** One side of a changed section: unchanged words plus this side's own changes, struck or underlined. */
function Side({ parts, side }: { parts: DiffPart[]; side: "before" | "after" }) {
  const shown = parts.filter((p) => p.kind === "same" || p.kind === (side === "before" ? "removed" : "added"));
  if (shown.length === 0) return <>{DIFF_COPY.empty}</>;
  return (
    <>
      {shown.map((p, i) => {
        if (p.kind === "same") return <span key={i}>{p.text}</span>;
        const Tag = p.kind === "removed" ? "del" : "ins";
        return (
          <Tag key={i} className={p.kind === "removed" ? REMOVED : ADDED}>
            <span className="sr-only">[{p.kind === "removed" ? DIFF_COPY.removed : DIFF_COPY.added}: </span>
            {p.text}
            <span className="sr-only">]</span>
          </Tag>
        );
      })}
    </>
  );
}

/** Groups word level parts into changes: what was removed and what was added in its place. */
function changesOf(parts: DiffPart[]): { removed: string; added: string }[] {
  const out: { removed: string; added: string }[] = [];
  let cur: { removed: string; added: string } | null = null;
  for (const p of parts) {
    if (p.kind === "same") {
      // Whitespace between two changed runs keeps them as one change.
      if (cur && p.text.trim() === "") {
        cur.removed += p.text;
        cur.added += p.text;
        continue;
      }
      if (cur) out.push(cur);
      cur = null;
      continue;
    }
    cur ??= { removed: "", added: "" };
    cur[p.kind] += p.text;
  }
  if (cur) out.push(cur);
  return out.map((c) => ({ removed: c.removed.trim(), added: c.added.trim() })).filter((c) => c.removed || c.added);
}

/**
 * Spec 8.5 source diff: each changed section side by side, old version left and new version right. Changes are
 * marked with color, a strike or underline and hidden words, and listed below in text as Removed and Added, so
 * nothing relies on color.
 */
export function SourceDiff({ sections, fromVersion, toVersion }: { sections: SectionChange[]; fromVersion: number; toVersion: number }) {
  if (sections.length === 0) return <p className="text-body text-ink-secondary">{DRIFT_SCREEN.diffNone}</p>;
  return (
    <div className="flex flex-col gap-6" data-testid="source-diff">
      <p className="text-dense text-ink-secondary">{DRIFT_SCREEN.diffHelp}</p>
      {sections.map((s, idx) => {
        const parts = diffText(s.before, s.after);
        const changes = s.kind === "changed" ? changesOf(parts) : [];
        const label =
          s.kind === "added" ? DRIFT_SCREEN.sectionAdded : s.kind === "removed" ? DRIFT_SCREEN.sectionRemoved : DRIFT_SCREEN.sectionChanged;
        const headingId = `section-change-${idx}`;
        return (
          <section key={`${s.kind}-${idx}`} aria-labelledby={headingId} className="flex flex-col gap-3" data-testid="section-change" data-kind={s.kind}>
            <h3 id={headingId} className="text-body font-semibold text-ink">
              {s.heading} <span className="font-normal text-ink-secondary">({label})</span>
            </h3>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1">
                <p className="text-caption font-semibold text-ink-secondary">{DRIFT_SCREEN.before(fromVersion)}</p>
                <div className={box} data-side="before">
                  <Side parts={parts} side="before" />
                </div>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <p className="text-caption font-semibold text-ink-secondary">{DRIFT_SCREEN.after(toVersion)}</p>
                <div className={box} data-side="after">
                  <Side parts={parts} side="after" />
                </div>
              </div>
            </div>
            {changes.length ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-dense" data-testid="change-list">
                {changes.map((c, i) => (
                  <div key={i} className="contents">
                    {c.removed ? (
                      <>
                        <dt className="font-semibold text-ink-secondary">{DRIFT_SCREEN.removedLegend}</dt>
                        <dd className="text-ink [overflow-wrap:anywhere]" data-change="removed">
                          {c.removed}
                        </dd>
                      </>
                    ) : null}
                    {c.added ? (
                      <>
                        <dt className="font-semibold text-ink-secondary">{DRIFT_SCREEN.addedLegend}</dt>
                        <dd className="text-ink [overflow-wrap:anywhere]" data-change="added">
                          {c.added}
                        </dd>
                      </>
                    ) : null}
                  </div>
                ))}
              </dl>
            ) : null}
          </section>
        );
      })}
      <p className="text-caption text-ink-muted">{DRIFT_SCREEN.diffLegend}</p>
    </div>
  );
}
