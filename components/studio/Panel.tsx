import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type PanelProps = {
  title: string;
  /** Optional small control on the right of the title, such as a link. */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  headingLevel?: 2 | 3;
  id?: string;
};

/** Spec 8.0 panel: white surface, 1 px neutral border, 8 px radius, no shadow, no colored edges. */
export function Panel({ title, aside, children, className, bodyClassName, headingLevel = 2, id }: PanelProps) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={cn("rounded-lg border border-line bg-surface", className)}>
      <div className="flex min-h-12 items-center justify-between gap-3 border-b border-line px-4 py-2">
        <Heading id={headingId} className="text-lead font-semibold text-ink">
          {title}
        </Heading>
        {aside ? <div className="shrink-0">{aside}</div> : null}
      </div>
      <div className={cn("p-4", bodyClassName)}>{children}</div>
    </section>
  );
}

/** A short sentence and at most one action, for an empty list (spec 8.0 empty states). */
export function EmptyState({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 py-2">
      <p className="text-body text-ink-secondary">{text}</p>
      {action}
    </div>
  );
}

/** Loading placeholder shaped like the panels below a page header (spec 8.0 loading). */
export function PanelSkeleton({ rows = 1 }: { rows?: number }) {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-48 animate-pulse rounded-lg border border-line bg-surface" />
      ))}
    </div>
  );
}
