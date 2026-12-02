import type { ReactNode } from "react";
import { OctagonAlert } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { cn } from "@/lib/utils";

/** Shared control styles: 6 px radius, strong border, brand focus ring (spec 8.0 forms). */
export const controlClass =
  "w-full rounded-md border border-line-strong bg-surface px-3 text-body text-ink placeholder:text-ink-muted hover:border-ink-muted focus-visible:border-brand-700 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-brand-700 disabled:cursor-not-allowed disabled:bg-canvas disabled:text-ink-secondary read-only:bg-canvas read-only:hover:border-line-strong";
export const inputClass = cn(controlClass, "h-9");
export const selectClass = cn(controlClass, "h-9 pr-8");
export const textareaClass = cn(controlClass, "min-h-24 py-2");

type FieldProps = {
  id: string;
  label: string;
  help?: string;
  error?: string | null;
  children: ReactNode;
  className?: string;
  /** Hide the label visually when a nearby heading already names the field. */
  srOnlyLabel?: boolean;
};

/** Label above the field, helper text below, errors in danger color with an icon (spec 8.0 forms). */
export function Field({ id, label, help, error, children, className, srOnlyLabel }: FieldProps) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className={cn("text-body font-semibold text-ink", srOnlyLabel && "sr-only")}>
        {label}
      </label>
      {children}
      {help ? (
        <p id={`${id}-help`} className="text-dense text-ink-muted">
          {help}
        </p>
      ) : null}
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </div>
  );
}

export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="flex items-start gap-1.5 text-dense text-danger">
      <OctagonAlert {...ICON_INLINE} className="mt-px shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** Ids for aria-describedby: help and error texts that are present. */
export function describedBy(id: string, opts: { help?: boolean; error?: boolean }): string | undefined {
  const ids = [opts.help ? `${id}-help` : "", opts.error ? `${id}-error` : ""].filter(Boolean);
  return ids.length ? ids.join(" ") : undefined;
}
