import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { buttonVariants } from "@/components/ui/button";
import { PAGING } from "@/lib/copy/shell";
import { pageNumbers, type Page } from "@/lib/paging";
import { cn } from "@/lib/utils";

type Props = {
  /** The list's name, so each page control on a screen has its own landmark name. */
  label: string;
  /** Where the list is: the result of paginate or a paged loader. */
  paging: Pick<Page<unknown>, "page" | "pages" | "total" | "size">;
  /** The address of a page, keeping the list's filters (see pageHref in lib/paging.ts). */
  hrefFor: (page: number) => string;
  className?: string;
};

/**
 * Page controls under a long list: where you are and how many rows there are, then Previous, page numbers and
 * Next. Plain links, so the keyboard, a new tab and the back button all work. Nothing shows for one page.
 */
export function Pagination({ label, paging, hrefFor, className }: Props) {
  const { page, pages, total, size } = paging;
  if (pages <= 1) return null;
  const from = (page - 1) * size + 1;
  const to = Math.min(total, page * size);
  const step = buttonVariants({ variant: "secondary", size: "sm" });
  const off = `${step} pointer-events-none opacity-50`;
  const number = "inline-flex h-8 min-w-8 items-center justify-center rounded-md px-2 text-dense font-semibold tabular-nums";

  return (
    <nav
      aria-label={PAGING.label(label)}
      className={cn("flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between", className)}
      data-testid="pagination"
    >
      <p role="status" className="text-dense text-ink-secondary" data-testid="pagination-status">
        {PAGING.status(page, pages, from, to, total)}
      </p>
      <ul className="flex flex-wrap items-center gap-1">
        <li>
          {page > 1 ? (
            <Link href={hrefFor(page - 1)} className={step} rel="prev" aria-label={PAGING.previousPage}>
              <ChevronLeft {...ICON_INLINE} />
              {PAGING.previous}
            </Link>
          ) : (
            <span className={off} role="link" aria-disabled="true">
              <ChevronLeft {...ICON_INLINE} />
              {PAGING.previous}
            </span>
          )}
        </li>
        {pageNumbers(page, pages).map((n, i) =>
          n === "gap" ? (
            <li key={`gap${i}`} aria-hidden="true" className="hidden px-1 text-ink-secondary sm:block">
              …
            </li>
          ) : (
            <li key={n} className="hidden sm:block">
              <Link
                href={hrefFor(n)}
                aria-label={PAGING.page(n)}
                aria-current={n === page ? "page" : undefined}
                className={cn(
                  number,
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700",
                  n === page ? "bg-brand-700 text-white hover:bg-brand-800" : "text-ink hover:bg-hover",
                )}
              >
                {n}
              </Link>
            </li>
          ),
        )}
        <li>
          {page < pages ? (
            <Link href={hrefFor(page + 1)} className={step} rel="next" aria-label={PAGING.nextPage}>
              {PAGING.next}
              <ChevronRight {...ICON_INLINE} />
            </Link>
          ) : (
            <span className={off} role="link" aria-disabled="true">
              {PAGING.next}
              <ChevronRight {...ICON_INLINE} />
            </span>
          )}
        </li>
      </ul>
    </nav>
  );
}
