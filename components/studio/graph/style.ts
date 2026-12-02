import type { GraphPiece, LinkType, ServingState } from "@/lib/studio/graph";

/** Piece colours by type, from the app's palette. Shape tells types apart too, so colour is never the only cue. */
export const TYPE_COLORS: Record<GraphPiece["type"], string> = {
  article: "var(--status-info)",
  task: "var(--brand-700)",
  script: "var(--status-legal)",
};

export const LINK_COLORS: Record<LinkType, string> = {
  explains: "var(--status-info)",
  uses: "var(--brand-700)",
  requires_disclaimer: "var(--status-legal)",
  escalates_to: "var(--status-danger)",
  duplicate_of: "var(--status-stale)",
  variant_of: "var(--ink-muted)",
  made_from: "var(--line-strong)",
};

/** Pieces channels do not serve now are drawn dimmed. */
export const isDimmed = (s: ServingState) => s === "offline" || s === "stopped" || s === "retired" || s === "not_published";

/** Shortens a title for a node label; the full title shows on hover. */
export const truncate = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);
