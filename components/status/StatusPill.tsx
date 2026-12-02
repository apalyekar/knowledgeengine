import { CircleCheck, Clock, FilePen, Info, OctagonAlert, Scale, Stethoscope, TriangleAlert, type LucideIcon } from "lucide-react";
import { STATUS_LABELS } from "@/lib/copy/shell";
import { cn } from "@/lib/utils";

export type StatusTone = keyof typeof STATUS_LABELS;

const TONES: Record<StatusTone, { icon: LucideIcon; className: string }> = {
  success: { icon: CircleCheck, className: "bg-success-tint text-success" },
  info: { icon: Info, className: "bg-info-tint text-info" },
  warning: { icon: TriangleAlert, className: "bg-warning-tint text-warning" },
  danger: { icon: OctagonAlert, className: "bg-danger-tint text-danger" },
  legal: { icon: Scale, className: "bg-legal-tint text-legal" },
  clinical: { icon: Stethoscope, className: "bg-clinical-tint text-clinical" },
  stale: { icon: Clock, className: "bg-stale-tint text-stale" },
  draft: { icon: FilePen, className: "bg-canvas text-ink-secondary" },
};

type StatusPillProps = {
  tone: StatusTone;
  /** The word shown next to the icon. Defaults to the standard label for the tone. */
  label?: string;
  className?: string;
};

/** Status is never shown by color alone: icon, word and an 8 percent tint, with no border. */
export function StatusPill({ tone, label, className }: StatusPillProps) {
  const { icon: Icon, className: toneClass } = TONES[tone];
  return (
    <span
      data-tone={tone}
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-full px-2 text-caption font-semibold whitespace-nowrap",
        toneClass,
        className,
      )}
    >
      <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
      {label ?? STATUS_LABELS[tone]}
    </span>
  );
}
