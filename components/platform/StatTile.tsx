import type { ReactNode } from "react";

/** One Overview figure: a label, the value and one line saying exactly what it counts. No colored edges. */
export function StatTile({ label, value, help, children }: { label: string; value: string; help: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface p-4">
      <dt className="text-dense font-semibold text-ink-secondary">{label}</dt>
      <dd className="text-page font-semibold text-ink tabular-nums">{value}</dd>
      {children}
      <dd className="text-caption text-ink-secondary">{help}</dd>
    </div>
  );
}

/** A plain bar for used against a limit, with the numbers exposed to assistive technology. */
export function UsageMeter({ used, max, label }: { used: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, (used / max) * 100) : 0;
  return (
    <dd className="py-1">
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.min(used, max)}
        className="h-2 w-full overflow-hidden rounded-full bg-canvas"
      >
        <div className="h-full rounded-full bg-brand-700" style={{ width: `${pct}%` }} />
      </div>
    </dd>
  );
}
