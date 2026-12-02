import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Spec 8.0 tables: 40 px rows, sticky header, no zebra, hover background, right aligned numbers. */
export function DataTable({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("overflow-x-auto rounded-lg border border-line bg-surface", className)}>
      <table aria-label={label} className="w-full border-collapse text-dense">
        {children}
      </table>
    </div>
  );
}

export function Th({ children, align = "left", className }: { children: ReactNode; align?: "left" | "right"; className?: string }) {
  return (
    <th
      scope="col"
      className={cn(
        "sticky top-0 h-10 border-b border-line bg-surface px-4 text-caption font-semibold whitespace-nowrap text-ink-secondary",
        align === "right" ? "text-right" : "text-left",
        className,
      )}
    >
      {children}
    </th>
  );
}

export function Td({ children, align = "left", className }: { children: ReactNode; align?: "left" | "right"; className?: string }) {
  return (
    <td className={cn("h-10 border-b border-line px-4 py-2 align-middle text-ink", align === "right" && "text-right tabular-nums", className)}>
      {children}
    </td>
  );
}

export const rowClass = "hover:bg-hover [&:last-child>td]:border-b-0";
export const cellLinkClass = "rounded-sm font-semibold text-brand-700 [overflow-wrap:anywhere] hover:text-brand-800 hover:underline";
