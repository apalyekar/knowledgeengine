/**
 * The Knowledge Graph screen's data (decision log 2026-12-01). Pure functions with no server imports, so the
 * builder runs on the server and the filters run in the browser on the same plain data. Read only: nothing here
 * writes edges or changes what answers use.
 */
import type { Edge, Intent, Unit } from "@/lib/domain/schemas";
import { servedToConsumers } from "./library";

type Row = Unit & { id: string };
type Language = Unit["language"];

export type EdgeType = Edge["type"];
/** Stored edge types, in the order the legend and filters show them. */
export const EDGE_TYPES: readonly EdgeType[] = ["explains", "uses", "requires_disclaimer", "escalates_to", "duplicate_of", "variant_of"];
/** Lines drawn dashed: they say two pieces are the same knowledge, not that one needs the other. */
export const DASHED_EDGES: ReadonlySet<EdgeType> = new Set<EdgeType>(["duplicate_of", "variant_of"]);
/** A link from a piece to the document it was made from (drawn only when documents are shown). */
export type LinkType = EdgeType | "made_from";

/**
 * What channels do with a piece now. `pending` is a published piece whose document changed (stale) and waits for
 * an update; `stopped` is one the review or expiry rule took offline; `offline` was taken offline by an approver.
 */
export type ServingState = "live" | "pending" | "offline" | "stopped" | "not_published" | "retired";

export type GraphPiece = {
  id: string;
  title: string;
  type: Unit["type"];
  language: Language;
  serving: ServingState;
  /** The published version, or null when nothing is published. */
  publishedVersion: number | null;
  /**
   * The working copy's status and version, for roles the Knowledge library shows working state to. Null for
   * consumers (advocates), who see published facts only, as in the library.
   */
  working: { status: Unit["status"]; version: number } | null;
  /** Topic area keys, from the piece's intents. */
  areas: string[];
  /** Ids of the documents the piece was made from. */
  sources: string[];
};

export type GraphDocument = { id: string; title: string; removed: boolean };

export type GraphLink = {
  id: string;
  from: string;
  to: string;
  type: LinkType;
  /** Shown from the data rather than stored as an edge: language variants and documents. */
  derived: boolean;
};

export type GraphArea = { key: string; label: string; count: number };

/** Everything the screen needs, sent once per visit. Only the fields the graph shows. */
export type GraphData = { pieces: GraphPiece[]; documents: GraphDocument[]; links: GraphLink[]; areas: GraphArea[] };

export type GraphInput = {
  units: readonly Row[];
  edges: readonly Edge[];
  intents: readonly (Intent & { id: string })[];
  sources: readonly { id: string; title: string; status?: string }[];
  /** Whether the review or expiry rule stops this unit now (the shared serving predicate, via the library's view). */
  stopped: (u: Row) => boolean;
  /** Consumers (advocates) see served knowledge only, exactly as in the Knowledge library. */
  consumer: boolean;
};

export function servingState(u: Pick<Unit, "published" | "status" | "offline" | "servingState">, stoppedByRule: boolean): ServingState {
  if (u.status === "retired") return "retired";
  if (!u.published) return "not_published";
  if (u.offline) return "offline";
  if (stoppedByRule) return "stopped";
  return u.servingState === "stale" ? "pending" : "live";
}

const areaKey = (domain: string, topic: string) => `${domain}|${topic}`;
const areaLabel = (domain: string, topic: string) => (topic && domain ? `${domain}, ${topic}` : domain || topic);
const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Builds the graph a role may see: permission and serving rules first, then nodes, links and topic areas. */
export function buildGraphData(input: GraphInput): GraphData {
  const intents = new Map(input.intents.map((i) => [i.id, i]));
  const visible = input.units.filter((u) => !input.consumer || servedToConsumers(u, input.stopped(u)));
  const ids = new Set(visible.map((u) => u.id));
  const areaLabels = new Map<string, string>();

  const pieces: GraphPiece[] = visible.map((u) => {
    const areas = new Set<string>();
    for (const id of u.intentIds) {
      const intent = intents.get(id);
      if (!intent) continue;
      const key = areaKey(intent.domain, intent.topic);
      areas.add(key);
      areaLabels.set(key, areaLabel(intent.domain, intent.topic));
    }
    if (areas.size === 0 && (u.domain || u.topic)) {
      // A piece with no known intent still belongs somewhere: its own domain and topic.
      const key = areaKey(u.domain, u.topic);
      areas.add(key);
      areaLabels.set(key, areaLabel(u.domain, u.topic));
    }
    return {
      id: u.id,
      title: u.published?.title ?? u.title,
      type: u.type,
      language: u.language,
      serving: servingState(u, input.stopped(u)),
      publishedVersion: u.published?.version ?? null,
      working: input.consumer ? null : { status: u.status, version: u.version },
      areas: [...areas].sort(),
      sources: [...new Set(u.sourceRefs.map((r) => r.sourceId))].sort(),
    };
  });

  // Stored edges between pieces this role can see; a line to a hidden piece is never drawn.
  const links: GraphLink[] = [];
  const seen = new Set<string>();
  const variantPairs = new Set<string>();
  for (const e of input.edges) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue;
    const id = `${e.type}:${e.from}:${e.to}`;
    if (seen.has(id)) continue;
    seen.add(id);
    links.push({ id, from: e.from, to: e.to, type: e.type, derived: false });
    if (e.type === "variant_of") variantPairs.add(pairKey(e.from, e.to));
  }

  // Language variants share a variant group. Each one links to its English piece (or the piece it translates).
  const byGroup = new Map<string, Row[]>();
  for (const u of visible) byGroup.set(u.variantGroupId, [...(byGroup.get(u.variantGroupId) ?? []), u]);
  for (const group of byGroup.values()) {
    if (group.length < 2) continue;
    const english = group.find((u) => u.language === "en");
    for (const u of group) {
      const to = u.translationOf && ids.has(u.translationOf) && u.translationOf !== u.id ? u.translationOf : u.language !== "en" ? english?.id : undefined;
      if (!to || to === u.id || variantPairs.has(pairKey(u.id, to))) continue;
      variantPairs.add(pairKey(u.id, to));
      links.push({ id: `variant_of:${u.id}:${to}`, from: u.id, to, type: "variant_of", derived: true });
    }
  }

  const used = new Set(pieces.flatMap((p) => p.sources));
  const documents = input.sources
    .filter((s) => used.has(s.id))
    .map((s) => ({ id: s.id, title: s.title, removed: s.status === "retired" }))
    .sort((a, b) => a.title.localeCompare(b.title));

  // Counted as the default view shows them: retired pieces are hidden until the status filter asks for them.
  const counts = new Map<string, number>();
  for (const p of pieces) for (const a of p.areas) counts.set(a, (counts.get(a) ?? 0) + (p.serving === "retired" ? 0 : 1));
  const areas = [...counts]
    // An area whose pieces are all retired is not offered; Show all with the Retired status reaches them.
    .filter(([, count]) => count > 0)
    .map(([key, count]) => ({ key, label: areaLabels.get(key) ?? key, count }))
    // Most pieces first, so the screen opens on the busiest topic area.
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return { pieces: pieces.sort((a, b) => a.title.localeCompare(b.title) || a.language.localeCompare(b.language)), documents, links, areas };
}

/** Status filter values. `current` hides retired pieces; consumers only ever see live and pending pieces. */
export const STATUS_FILTERS = ["current", "live", "pending", "offline", "not_published", "retired", "all"] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];
export const CONSUMER_STATUS_FILTERS: readonly StatusFilter[] = ["current", "live", "pending"];
export type LanguageFilter = "both" | Language;

export type GraphFilters = {
  /** A topic area key, or null for every area ("Show all"). */
  area: string | null;
  edgeTypes: ReadonlySet<EdgeType>;
  language: LanguageFilter;
  status: StatusFilter;
  showDocuments: boolean;
};

/** Pieces shown for one topic area at most, so the default view stays readable. "Show all" has no cap. */
export const AREA_CAP = 80;

export const DEFAULT_FILTERS = (data: Pick<GraphData, "areas">): GraphFilters => ({
  area: data.areas[0]?.key ?? null,
  edgeTypes: new Set(EDGE_TYPES),
  language: "both",
  status: "current",
  showDocuments: false,
});

function statusMatches(p: GraphPiece, status: StatusFilter): boolean {
  switch (status) {
    case "all":
      return true;
    case "current":
      return p.serving !== "retired";
    case "offline":
      return p.serving === "offline" || p.serving === "stopped";
    default:
      return p.serving === status;
  }
}

export type GraphView = {
  pieces: (GraphPiece & { outside: boolean })[];
  documents: GraphDocument[];
  links: GraphLink[];
  /** Pieces in the area left out by the cap. */
  hidden: number;
};

/**
 * The nodes and links to draw. One topic area shows its pieces plus the pieces they link to directly from other
 * areas (marked `outside`), so a shared disclaimer is not lost. Links are drawn only between drawn nodes.
 */
export function selectGraph(data: GraphData, f: GraphFilters): GraphView {
  const eligible = data.pieces.filter((p) => (f.language === "both" || p.language === f.language) && statusMatches(p, f.status));
  const byId = new Map(eligible.map((p) => [p.id, p]));
  const pieceLinks = data.links.filter((l) => l.type !== "made_from" && f.edgeTypes.has(l.type as EdgeType) && byId.has(l.from) && byId.has(l.to));

  let shown: (GraphPiece & { outside: boolean })[];
  let hidden = 0;
  if (f.area === null) {
    shown = eligible.map((p) => ({ ...p, outside: false }));
  } else {
    const area = f.area;
    const inArea = eligible.filter((p) => p.areas.includes(area));
    hidden = Math.max(0, inArea.length - AREA_CAP);
    const core = new Set(inArea.slice(0, AREA_CAP).map((p) => p.id));
    const areaIds = new Set(inArea.map((p) => p.id));
    const outside = new Set<string>();
    for (const l of pieceLinks) {
      // Pieces of this area left out by the cap stay out; only other areas' neighbours are added.
      if (core.has(l.from) && !areaIds.has(l.to)) outside.add(l.to);
      if (core.has(l.to) && !areaIds.has(l.from)) outside.add(l.from);
    }
    shown = [
      ...inArea.slice(0, AREA_CAP).map((p) => ({ ...p, outside: false })),
      ...eligible.filter((p) => outside.has(p.id)).map((p) => ({ ...p, outside: true })),
    ];
  }

  const drawn = new Set(shown.map((p) => p.id));
  const links = pieceLinks.filter((l) => drawn.has(l.from) && drawn.has(l.to));
  let documents: GraphDocument[] = [];
  if (f.showDocuments) {
    const docs = new Map(data.documents.map((d) => [d.id, d]));
    const used = new Set<string>();
    for (const p of shown) {
      if (p.outside) continue;
      for (const s of p.sources) {
        if (!docs.has(s)) continue;
        used.add(s);
        links.push({ id: `made_from:${p.id}:${s}`, from: p.id, to: docNodeId(s), type: "made_from", derived: true });
      }
    }
    documents = data.documents.filter((d) => used.has(d.id));
  }
  return { pieces: shown, documents, links, hidden };
}

/**
 * The filters that show a piece the user asked for (from search or a link), changing as little as possible: the
 * current topic area if the piece is drawn there, else one of its own areas, else Show all, with the language
 * widened to both when needed. The status filter is never changed: null means the status filter hides the piece,
 * so the screen says so instead of silently showing other states.
 */
export function filtersToShow(data: GraphData, f: GraphFilters, id: string): GraphFilters | null {
  const piece = data.pieces.find((p) => p.id === id);
  if (!piece) return null;
  const language: LanguageFilter = f.language === "both" || f.language === piece.language ? f.language : "both";
  const areas = [f.area, ...piece.areas.filter((a) => a !== f.area), null].filter((a, i, all) => all.indexOf(a) === i);
  for (const area of areas) {
    if (area !== null && !piece.areas.includes(area)) continue;
    const next = { ...f, area, language };
    if (selectGraph(data, next).pieces.some((p) => p.id === id)) return next;
  }
  return null;
}

/** Document node ids live beside piece ids, so they carry a prefix that no unit id has. */
export const docNodeId = (sourceId: string) => `doc:${sourceId}`;
export const isDocNode = (id: string) => id.startsWith("doc:");

/** Pieces whose title matches every word typed, best (title starts with the text) first. */
export function searchPieces(pieces: readonly GraphPiece[], query: string, limit = 8): GraphPiece[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/);
  return pieces
    .filter((p) => terms.every((t) => p.title.toLowerCase().includes(t)))
    .sort((a, b) => Number(b.title.toLowerCase().startsWith(q)) - Number(a.title.toLowerCase().startsWith(q)) || a.title.localeCompare(b.title))
    .slice(0, limit);
}

/** A node's links grouped by how they read from that node (for example "Uses" and "Used by"). */
export function linksOf(nodeId: string, links: readonly GraphLink[]): { type: LinkType; direction: "out" | "in"; other: string }[] {
  return links
    .filter((l) => l.from === nodeId || l.to === nodeId)
    .map((l) => (l.from === nodeId ? { type: l.type, direction: "out" as const, other: l.to } : { type: l.type, direction: "in" as const, other: l.from }));
}
