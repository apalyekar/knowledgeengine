import type { ReactNode } from "react";
import { CircleCheck, Info, OctagonAlert } from "lucide-react";
import { ICON_INLINE } from "@/components/shell/icons";
import { STUDIO_COMMON } from "@/lib/copy/studio";
import { cn } from "@/lib/utils";

const TONES = {
  info: { icon: Info, className: "bg-canvas text-ink-secondary", role: "note" },
  success: { icon: CircleCheck, className: "bg-success-tint text-success", role: "status" },
  danger: { icon: OctagonAlert, className: "bg-danger-tint text-danger", role: "alert" },
} as const;

/** A calm inline message: icon and words on a tint, never a colored edge. */
export function Notice({
  tone = "info",
  children,
  className,
}: {
  tone?: keyof typeof TONES;
  children: ReactNode;
  className?: string;
}) {
  const { icon: Icon, className: toneClass, role } = TONES[tone];
  return (
    <div role={role} className={cn("flex items-start gap-2 rounded-md px-3 py-2 text-body", toneClass, className)}>
      <Icon {...ICON_INLINE} className="mt-0.5 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Shown on Studio screens in the shared showcase, where write controls are disabled. */
export function ShowcaseNote() {
  return <Notice>{STUDIO_COMMON.showcaseNote}</Notice>;
}
