import { DIFF_COPY } from "@/lib/copy/studio";
import { diffText, type DiffPart } from "@/lib/studio/diff";
import { cn } from "@/lib/utils";

const ADDED = "rounded-sm bg-success-tint text-success underline decoration-1 underline-offset-2";
const REMOVED = "rounded-sm bg-danger-tint text-danger line-through decoration-1";

function Part({ part }: { part: DiffPart }) {
  if (part.kind === "same") return <span>{part.text}</span>;
  if (part.kind === "added") {
    return (
      <ins className={ADDED}>
        <span className="sr-only">[{DIFF_COPY.added}: </span>
        {part.text}
        <span className="sr-only">]</span>
      </ins>
    );
  }
  return (
    <del className={REMOVED}>
      <span className="sr-only">[{DIFF_COPY.removed}: </span>
      {part.text}
      <span className="sr-only">]</span>
    </del>
  );
}

const textBox = "whitespace-pre-wrap break-words rounded-md border border-line bg-canvas p-3 text-dense text-ink";

type DiffViewProps = {
  before: string;
  after: string;
  /** "inline" shows one text with additions and removals; "split" shows each side with its own changes. */
  mode?: "inline" | "split";
  beforeLabel?: string;
  afterLabel?: string;
  className?: string;
};

/** Word level text comparison. Changes are marked with color, a text decoration and hidden words for screen readers. */
export function DiffView({ before, after, mode = "inline", beforeLabel, afterLabel, className }: DiffViewProps) {
  const parts = diffText(before, after);
  if (mode === "inline") {
    return (
      <div className={cn("flex flex-col gap-2", className)}>
        <div className={textBox} data-testid="diff-inline">
          {parts.length ? parts.map((p, i) => <Part key={i} part={p} />) : DIFF_COPY.empty}
        </div>
        <p className="text-caption text-ink-muted">{DIFF_COPY.legend}</p>
      </div>
    );
  }
  const left = parts.filter((p) => p.kind !== "added");
  const right = parts.filter((p) => p.kind !== "removed");
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1">
          {beforeLabel ? <p className="text-caption font-semibold text-ink-secondary">{beforeLabel}</p> : null}
          <div className={textBox}>{left.length ? left.map((p, i) => <Part key={i} part={p} />) : DIFF_COPY.empty}</div>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          {afterLabel ? <p className="text-caption font-semibold text-ink-secondary">{afterLabel}</p> : null}
          <div className={textBox}>{right.length ? right.map((p, i) => <Part key={i} part={p} />) : DIFF_COPY.empty}</div>
        </div>
      </div>
      <p className="text-caption text-ink-muted">{DIFF_COPY.legend}</p>
    </div>
  );
}
