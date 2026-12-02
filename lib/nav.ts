import { canAny, type Action } from "@/lib/auth/permissions";
import type { Role } from "@/lib/auth/personas";
import { NAV } from "@/lib/copy/shell";

export type NavIcon =
  | "upload"
  | "files"
  | "blocks"
  | "review"
  | "drift"
  | "gaps"
  | "library"
  | "graph"
  | "advocate"
  | "chat"
  | "overview"
  | "traces"
  | "api"
  | "policy"
  | "handoffs"
  | "audit"
  | "settings"
  | "visitors";

export type NavItem = {
  key: keyof typeof NAV.items;
  href: string;
  icon: NavIcon;
  /** Shown when the role can perform any of these actions (spec 6.1). */
  actions: readonly Action[];
  /**
   * Shown only to the owner session (lib/auth/owner.ts), whatever the role. The screen itself answers not found
   * to everyone else, so the proxy leaves these paths to it.
   */
  ownerOnly?: true;
};

export type NavGroup = { key: keyof typeof NAV.groups; items: readonly NavItem[] };

const APPROVALS: readonly Action[] = ["approvePeer", "approveLegal", "approveClinical"];

/** Left navigation from spec 8.0. Items a persona cannot use are hidden, never disabled. */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    key: "studio",
    items: [
      { key: "ingest", href: "/studio/ingest", icon: "upload", actions: ["ingest"] },
      { key: "sources", href: "/studio/sources", icon: "files", actions: ["ingest", "retireSource"] },
      { key: "review", href: "/studio/review", icon: "review", actions: APPROVALS },
      { key: "drift", href: "/studio/drift", icon: "drift", actions: ["simulateDrift", "resolveConflict"] },
      { key: "gaps", href: "/studio/gaps", icon: "gaps", actions: ["viewGaps"] },
      { key: "library", href: "/studio/library", icon: "library", actions: ["viewLibrary"] },
      { key: "graph", href: "/studio/graph", icon: "graph", actions: ["viewLibrary"] },
    ],
  },
  {
    key: "channels",
    items: [
      { key: "advocate", href: "/advocate", icon: "advocate", actions: ["askAdvocate"] },
      { key: "chat", href: "/chat", icon: "chat", actions: ["askMember"] },
    ],
  },
  {
    key: "platform",
    items: [
      { key: "overview", href: "/platform/overview", icon: "overview", actions: ["viewPlatform"] },
      { key: "traces", href: "/platform/traces", icon: "traces", actions: ["viewPlatform"] },
      { key: "api", href: "/platform/api", icon: "api", actions: ["manageKeys"] },
      { key: "riskPolicy", href: "/platform/risk-policy", icon: "policy", actions: ["proposeRiskPolicy", "approveRiskPolicy"] },
      { key: "handoffs", href: "/platform/handoffs", icon: "handoffs", actions: ["viewHandoffs"] },
      { key: "audit", href: "/platform/audit", icon: "audit", actions: ["viewPlatform"] },
      { key: "settings", href: "/platform/settings", icon: "settings", actions: ["resetWorkspace"] },
      { key: "visitors", href: "/platform/visitors", icon: "visitors", actions: [], ownerOnly: true },
    ],
  },
];

/** The navigation a role may see, with empty groups removed. Owner only items appear only with `owner`. */
export function navForRole(role: Role, opts: { owner?: boolean } = {}): NavGroup[] {
  const visible = (item: NavItem) => (item.ownerOnly ? opts.owner === true : canAny(role, item.actions));
  return NAV_GROUPS.map((group) => ({ ...group, items: group.items.filter(visible) })).filter((group) => group.items.length > 0);
}

/** The nav item a path belongs to, matching the longest href prefix. */
export function activeNavHref(pathname: string, groups: readonly NavGroup[]): string | undefined {
  let best: string | undefined;
  for (const group of groups) {
    for (const item of group.items) {
      if ((pathname === item.href || pathname.startsWith(`${item.href}/`)) && (!best || item.href.length > best.length)) {
        best = item.href;
      }
    }
  }
  return best;
}

/**
 * Screens outside the navigation that still need a role. The unit editor has no nav item (the Knowledge library
 * is the way in, owner decision 2026-11-30); the bare /studio/units path redirects to the library.
 */
const GUARDED_PREFIXES: readonly { prefix: string; actions: readonly Action[] }[] = [
  { prefix: "/studio/units/", actions: ["editDraft", "acceptSuggestion", ...APPROVALS] },
];

/**
 * Whether a role may open a screen. A path under a nav item needs that item's actions, and a guarded path
 * outside the navigation needs its own; other paths are left to the screen itself.
 */
export function canOpenPath(role: Role, pathname: string): boolean {
  const guarded = GUARDED_PREFIXES.find((g) => pathname.startsWith(g.prefix));
  if (guarded) return canAny(role, guarded.actions);
  const href = activeNavHref(pathname, NAV_GROUPS);
  if (!href) return true;
  const item = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.href === href);
  // Owner only screens answer not found themselves, for every role, so a redirect never hints they exist.
  if (item?.ownerOnly) return true;
  return item ? canAny(role, item.actions) : true;
}
