import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { BREADCRUMB_LABEL } from "@/lib/copy/shell";

export type Crumb = { label: string; href?: string };

type PageHeaderProps = {
  title: string;
  description: string;
  breadcrumb?: readonly Crumb[];
  /** At most one primary action, shown on the right. */
  action?: ReactNode;
};

/** Spec 8.0 page header: breadcrumb, 24 px title, one line description, at most one primary action. */
export function PageHeader({ title, description, breadcrumb, action }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-1">
      {breadcrumb && breadcrumb.length > 0 ? (
        <nav aria-label={BREADCRUMB_LABEL}>
          <ol className="flex flex-wrap items-center gap-1 text-caption text-ink-secondary [overflow-wrap:anywhere]">
            {breadcrumb.map((crumb, i) => (
              <li key={`${crumb.label}${i}`} className="flex min-w-0 items-center gap-1">
                {i > 0 ? <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" /> : null}
                {crumb.href ? (
                  <Link href={crumb.href} className="rounded-sm hover:text-ink">
                    {crumb.label}
                  </Link>
                ) : (
                  <span aria-current="page">{crumb.label}</span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-page font-semibold text-ink [overflow-wrap:anywhere]">{title}</h1>
          <p className="mt-1 text-body text-ink-secondary [overflow-wrap:anywhere]">{description}</p>
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
    </header>
  );
}
