/**
 * User facing copy for the Knowledge Graph screen.
 * Rule: sentence case, action first, calm and plain, never a hyphen, en dash or em dash.
 */
import { formatCount } from "@/lib/format";
import { REVIEW_SCREEN, SIDE_PANEL, STUDIO_COMMON } from "./studio";

const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`;

export const GRAPH_SCREEN = {
  title: "Knowledge Graph",
  description: "See how pieces of knowledge link to each other and to the documents they come from. Pick a topic area to start.",
  controlsLabel: "Graph controls",
  topicLabel: "Topic area",
  topicOption: (label: string, n: number) => `${label} (${formatCount(n)})`,
  showAll: "Show all",
  showAllOption: (n: number) => `Show all (${formatCount(n)})`,
  searchLabel: "Find a piece",
  searchPlaceholder: "Type part of a title",
  searchResultsLabel: "Matching pieces",
  searchNone: "No piece matches. Try another word.",
  searchCount: (n: number) => (n === 0 ? "No matching pieces." : `${plural(n, "matching piece", "matching pieces")}. Choose one to show it.`),
  languageLabel: "Language",
  languageOptions: { both: "English and Spanish", en: "English", es: "Spanish" },
  statusLabel: "Status",
  statusOptions: {
    current: "All except retired",
    live: "Live",
    pending: "Update pending",
    offline: "Offline",
    not_published: "Not published",
    retired: "Retired",
    all: "All states",
  },
  linkTypesLabel: "Link types",
  showDocuments: "Show documents",
  showList: "Show as list",
  resetView: "Reset view",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  canvasLabel: (pieces: number, links: number) =>
    `Knowledge graph with ${plural(pieces, "piece", "pieces")} and ${plural(links, "link", "links")}. Turn on Show as list to read the same pieces and links.`,
  canvasHint: "Drag to move around, scroll or pinch to zoom. Hover a piece to see its links, and select it for details.",
  loading: "Loading the graph",
  summary: (pieces: number, links: number, documents: number) =>
    documents > 0
      ? `Showing ${plural(pieces, "piece", "pieces")}, ${plural(documents, "document", "documents")} and ${plural(links, "link", "links")}.`
      : `Showing ${plural(pieces, "piece", "pieces")} and ${plural(links, "link", "links")}.`,
  capped: (n: number) => `${plural(n, "more piece", "more pieces")} in this topic area ${n === 1 ? "is" : "are"} not shown, to keep the view readable. Use Find a piece or the filters to reach ${n === 1 ? "it" : "them"}.`,
  /** Names a status option the viewer has: advocates have no All states option, so they get All except retired. */
  hiddenByStatus: (title: string, consumer: boolean) =>
    `Choose ${consumer ? "All except retired" : "All states"} in Status to see ${title}. The current status filter hides it.`,
  empty: "No pieces match these filters. Change a filter or choose Show all to see more.",
  emptyWorkspace: "There is no knowledge to show yet. Pieces appear here once documents are uploaded.",
  legendLabel: "Legend",
  typesTitle: "Piece types",
  types: {
    article: "Article: an explanation",
    task: "Task: steps to follow",
    script: "Script: exact wording",
  },
  document: "Document",
  statusTitle: "Status",
  serving: {
    live: "Live",
    pending: "Update pending",
    offline: "Offline",
    stopped: "Offline by date",
    not_published: "Not published",
    retired: "Retired",
  },
  legendDimmed: "Offline, retired or not served: dimmed",
  legendPending: "Update pending: clock mark",
  legendOutside: "From another topic area: dashed outline",
  outside: "From another topic area",
  linkLabels: { ...SIDE_PANEL.edgeLabels, made_from: "Made from" },
  linkIncoming: { ...SIDE_PANEL.edgeIncoming, made_from: "Source for" },
  panel: {
    label: "Selected item",
    close: "Close details",
    type: "Type",
    language: "Language",
    status: "Status",
    workingStatus: "Working copy",
    publishedVersion: "Published version",
    notPublished: "Not published",
    version: (n: number) => `Version ${formatCount(n)}`,
    links: "Links",
    noLinks: "No links shown with the current filters.",
    focus: (title: string) => `Show ${title} in the graph`,
    openEditor: REVIEW_SCREEN.openEditor,
    open: STUDIO_COMMON.open,
    openDocument: "Open document",
    documentPieces: "Pieces made from it",
    removed: "This document was removed.",
    hint: "Select a piece in the graph or the list to see its details and links.",
  },
  list: {
    piecesLabel: "Pieces and their links",
    documentsLabel: "Documents",
    columns: { piece: "Piece", type: "Type", language: "Language", status: "Status", links: "Links", document: "Document", pieces: "Pieces made from it" },
    noLinks: "None",
    linkItem: (label: string, title: string) => `${label}: ${title}`,
    select: (title: string) => `Show details for ${title}`,
  },
} as const;
