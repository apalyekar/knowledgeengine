import {
  Activity,
  ArrowRightLeft,
  Blocks,
  Braces,
  ClipboardCheck,
  Files,
  GitCompareArrows,
  Headset,
  LayoutDashboard,
  Library,
  Network,
  MessageCircleQuestion,
  MessagesSquare,
  ScrollText,
  Settings,
  ShieldCheck,
  Upload,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { NavIcon } from "@/lib/nav";

/** Spec 8.0: Lucide icons at 16 px inline and 20 px in the nav, stroke 1.75. */
export const ICON_INLINE = { size: 16, strokeWidth: 1.75, "aria-hidden": true } as const;
export const ICON_NAV = { size: 20, strokeWidth: 1.75, "aria-hidden": true } as const;

export const NAV_ICONS: Record<NavIcon, LucideIcon> = {
  upload: Upload,
  files: Files,
  blocks: Blocks,
  review: ClipboardCheck,
  drift: GitCompareArrows,
  gaps: MessageCircleQuestion,
  library: Library,
  graph: Network,
  advocate: Headset,
  chat: MessagesSquare,
  overview: LayoutDashboard,
  traces: Activity,
  api: Braces,
  policy: ShieldCheck,
  handoffs: ArrowRightLeft,
  audit: ScrollText,
  settings: Settings,
  visitors: Users,
};
