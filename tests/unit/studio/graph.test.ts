import { GRAPH_SCREEN } from "@/lib/copy/graph";
import { ws } from "@/lib/db/paths";
import type { Edge, Intent, Unit } from "@/lib/domain/schemas";
import { groupAutoOffline } from "@/lib/drift/serving";
import {
  AREA_CAP,
  CONSUMER_STATUS_FILTERS,
  DEFAULT_FILTERS,
  EDGE_TYPES,
  STATUS_FILTERS,
  buildGraphData,
  docNodeId,
  filtersToShow,
  linksOf,
  searchPieces,
  selectGraph,
  type GraphFilters,
  type GraphInput,
} from "@/lib/studio/graph";
import { loadGraphData } from "@/lib/studio/graphData";
import { store, unit } from "../governance/helpers";

type Row = Unit & { id: string };

const PAST = "2020-01-01T00:00:00.000Z";
const published = (title: string, version = 1): Unit["published"] => ({
  version,
  title,
  summary: "",
  body: { type: "article", sections: [] },
  searchText: "",
  embedding: [],
  publishedAt: "2026-01-01T00:00:00.000Z",
  publishedBy: "marcus",
});

function row(id: string, over: Partial<Unit> = {}): Row {
  const title = over.title ?? id;
  return { ...unit({ title, status: "approved", published: published(title), retrievable: true, servingState: "live", sourceRefs: [], ...over }), id };
}

const intents: (Intent & { id: string })[] = [
  { id: "rx_refill", domain: "Pharmacy", topic: "Prescriptions", subtopic: "Refill", label: "Refill", exampleQuestions: [] },
  { id: "rx_new", domain: "Pharmacy", topic: "Prescriptions", subtopic: "New", label: "New", exampleQuestions: [] },
  { id: "rx_cost", domain: "Pharmacy", topic: "Pricing", subtopic: "Cost", label: "Cost", exampleQuestions: [] },
];

const edge = (from: string, to: string, type: Edge["type"]): Edge => ({ from, to, type, createdBy: "system" });

function fixture(): Row[] {
  return [
    row("refill_en", { title: "Refill a prescription", type: "task", intentIds: ["rx_refill"], variantGroupId: "vg_refill", sourceRefs: [{ sourceId: "doc1", sourceVersion: 1, sectionId: "s1", sectionHash: "h" }, { sourceId: "doc1", sourceVersion: 1, sectionId: "s2", sectionHash: "h" }] }),
    row("refill_es", { title: "Surtir una receta", type: "task", language: "es", intentIds: ["rx_refill"], variantGroupId: "vg_refill", translationOf: "refill_en", sourceRefs: [{ sourceId: "doc1", sourceVersion: 1, sectionId: "s1", sectionHash: "h" }] }),
    row("new_rx", { title: "New prescriptions", intentIds: ["rx_new"], variantGroupId: "vg_new" }),
    row("cost", { title: "Prescription cost", intentIds: ["rx_cost"], variantGroupId: "vg_cost" }),
    row("disclaimer", { title: "Pricing disclaimer", type: "script", intentIds: ["rx_cost"], variantGroupId: "vg_disc" }),
    row("draft", { title: "Draft piece", intentIds: ["rx_refill"], variantGroupId: "vg_draft", status: "draft", published: null, retrievable: false, servingState: null }),
    row("offline", { title: "Offline piece", intentIds: ["rx_refill"], variantGroupId: "vg_off", retrievable: false, offline: { at: PAST, by: "dana", role: "legal", reason: "x", publishedVersion: 1, publishedHash: "h" } }),
    row("retired", { title: "Retired piece", intentIds: ["rx_refill"], variantGroupId: "vg_ret", status: "retired" }),
    row("stale", { title: "Stale piece", intentIds: ["rx_refill"], variantGroupId: "vg_stale", servingState: "stale" }),
  ];
}

const EDGES: Edge[] = [
  edge("refill_en", "disclaimer", "requires_disclaimer"),
  edge("refill_en", "new_rx", "uses"),
  edge("cost", "disclaimer", "requires_disclaimer"),
  edge("retired", "refill_en", "duplicate_of"),
  edge("refill_en", "draft", "explains"),
  edge("refill_en", "offline", "escalates_to"),
  edge("refill_en", "missing_unit", "uses"),
  edge("refill_en", "new_rx", "uses"),
];

function input(over: Partial<GraphInput> = {}): GraphInput {
  return {
    units: fixture(),
    edges: EDGES,
    intents,
    sources: [{ id: "doc1", title: "Refill policy", status: "ready" }, { id: "doc_unused", title: "Unused", status: "ready" }],
    stopped: () => false,
    consumer: false,
    ...over,
  };
}

const filters = (data: ReturnType<typeof buildGraphData>, over: Partial<GraphFilters> = {}): GraphFilters => ({ ...DEFAULT_FILTERS(data), ...over });
const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort();

describe("Knowledge Graph data", () => {
  it("builds a node per piece with the fields the screen shows, and its serving state", () => {
    const data = buildGraphData(input());
    expect(data.pieces).toHaveLength(9);
    const refill = data.pieces.find((p) => p.id === "refill_en")!;
    expect(refill).toEqual({
      id: "refill_en",
      title: "Refill a prescription",
      type: "task",
      language: "en",
      serving: "live",
      publishedVersion: 1,
      working: { status: "approved", version: 1 },
      areas: ["Pharmacy|Prescriptions"],
      sources: ["doc1"],
    });
    const serving = Object.fromEntries(data.pieces.map((p) => [p.id, p.serving]));
    expect(serving).toMatchObject({ draft: "not_published", offline: "offline", retired: "retired", stale: "pending" });
    // No body text, summary or embedding goes to the browser.
    expect(Object.keys(refill)).not.toContain("body");
  });

  it("shows the published title when there is one, as the library does", () => {
    const units = fixture().map((u) => (u.id === "cost" ? { ...u, title: "Working title", published: published("Published title") } : u));
    expect(buildGraphData(input({ units })).pieces.find((p) => p.id === "cost")!.title).toBe("Published title");
  });

  it("keeps stored edges between visible pieces only, once each", () => {
    const data = buildGraphData(input());
    const stored = data.links.filter((l) => !l.derived);
    expect(stored.map((l) => l.id).sort()).toEqual(
      [
        "duplicate_of:retired:refill_en",
        "escalates_to:refill_en:offline",
        "explains:refill_en:draft",
        "requires_disclaimer:cost:disclaimer",
        "requires_disclaimer:refill_en:disclaimer",
        "uses:refill_en:new_rx",
      ].sort(),
    );
  });

  it("links a Spanish variant to its English piece, without doubling a stored variant edge", () => {
    const derived = buildGraphData(input()).links.filter((l) => l.type === "variant_of");
    expect(derived).toEqual([{ id: "variant_of:refill_es:refill_en", from: "refill_es", to: "refill_en", type: "variant_of", derived: true }]);
    const withStored = buildGraphData(input({ edges: [...EDGES, edge("refill_en", "refill_es", "variant_of")] })).links.filter((l) => l.type === "variant_of");
    expect(withStored).toHaveLength(1);
    expect(withStored[0].derived).toBe(false);
  });

  it("groups pieces into topic areas from their intents, most pieces first, not counting retired ones", () => {
    const data = buildGraphData(input());
    expect(data.areas).toEqual([
      { key: "Pharmacy|Prescriptions", label: "Pharmacy, Prescriptions", count: 6 },
      { key: "Pharmacy|Pricing", label: "Pharmacy, Pricing", count: 2 },
    ]);
    expect(DEFAULT_FILTERS(data).area).toBe("Pharmacy|Prescriptions");
  });

  it("falls back to the piece's own domain and topic when no intent is known", () => {
    const units = [row("lonely", { intentIds: ["unknown"], domain: "Member services", topic: "Contact" })];
    expect(buildGraphData(input({ units, edges: [] })).areas).toEqual([{ key: "Member services|Contact", label: "Member services, Contact", count: 1 }]);
  });

  it("lists only documents that pieces were made from", () => {
    expect(buildGraphData(input()).documents).toEqual([{ id: "doc1", title: "Refill policy", removed: false }]);
  });
});

describe("Knowledge Graph permissions and serving rules", () => {
  it("shows advocates exactly what the library shows them: no drafts, offline, retired or stopped pieces", () => {
    const data = buildGraphData(input({ consumer: true, stopped: (u) => u.id === "cost" }));
    expect(ids(data.pieces)).toEqual(["disclaimer", "new_rx", "refill_en", "refill_es", "stale"]);
    // Lines to hidden pieces are never drawn.
    expect(data.links.every((l) => data.pieces.some((p) => p.id === l.from) && data.pieces.some((p) => p.id === l.to))).toBe(true);
    expect(data.links.map((l) => l.id)).not.toContain("requires_disclaimer:cost:disclaimer");
  });

  it("sends advocates published facts only, never the working copy's status or version", () => {
    const units = fixture().map((u) => (u.id === "cost" ? { ...u, status: "in_review" as const, version: 3, published: published("Prescription cost", 2) } : u));
    const consumer = buildGraphData(input({ units, consumer: true })).pieces.find((p) => p.id === "cost")!;
    expect(consumer.working).toBeNull();
    expect(consumer.publishedVersion).toBe(2);
    expect(JSON.stringify(consumer)).not.toContain("in_review");
    const author = buildGraphData(input({ units })).pieces.find((p) => p.id === "cost")!;
    expect(author.working).toEqual({ status: "in_review", version: 3 });
  });

  it("shows every state to other roles, marking a stopped piece", () => {
    const data = buildGraphData(input({ stopped: (u) => u.id === "cost" }));
    expect(data.pieces).toHaveLength(9);
    expect(data.pieces.find((p) => p.id === "cost")!.serving).toBe("stopped");
  });

  it("follows the shared serving predicate: a Spanish variant stops with its English piece", () => {
    const units = fixture().map((u) => (u.id === "refill_en" ? { ...u, reviewBy: PAST } : u));
    const rules = { onOverdue: { article: "flag", task: "offline_after_grace", script: "flag" } as const, graceDays: 0 as const };
    const stopped = groupAutoOffline(units, rules, () => false);
    const data = buildGraphData(input({ units, consumer: true, stopped: (u) => stopped.has(u.id) }));
    expect(ids(data.pieces)).not.toContain("refill_en");
    expect(ids(data.pieces)).not.toContain("refill_es");
  });
});

describe("Knowledge Graph filters", () => {
  const data = buildGraphData(input());

  it("opens on one topic area and adds pieces from other areas that link to it", () => {
    const view = selectGraph(data, filters(data));
    const outside = view.pieces.filter((p) => p.outside).map((p) => p.id);
    expect(outside).toEqual(["disclaimer"]);
    expect(ids(view.pieces)).toEqual(["disclaimer", "draft", "new_rx", "offline", "refill_en", "refill_es", "stale"]);
    expect(view.pieces.map((p) => p.id)).not.toContain("cost");
  });

  it("shows every area with Show all", () => {
    const view = selectGraph(data, filters(data, { area: null, status: "all" }));
    expect(view.pieces).toHaveLength(9);
    expect(view.pieces.every((p) => !p.outside)).toBe(true);
  });

  it("filters by link type, and drops the neighbours only that link brought in", () => {
    const view = selectGraph(data, filters(data, { edgeTypes: new Set(EDGE_TYPES.filter((t) => t !== "requires_disclaimer")) }));
    expect(view.links.some((l) => l.type === "requires_disclaimer")).toBe(false);
    expect(ids(view.pieces)).not.toContain("disclaimer");
  });

  it("filters by language", () => {
    const es = selectGraph(data, filters(data, { language: "es" }));
    expect(ids(es.pieces)).toEqual(["refill_es"]);
    expect(es.links).toEqual([]);
    const en = selectGraph(data, filters(data, { language: "en" }));
    expect(ids(en.pieces)).not.toContain("refill_es");
    expect(en.links.some((l) => l.type === "variant_of")).toBe(false);
  });

  it("filters by status, hiding retired pieces by default", () => {
    expect(ids(selectGraph(data, filters(data)).pieces)).not.toContain("retired");
    expect(ids(selectGraph(data, filters(data, { status: "offline" })).pieces)).toEqual(["offline"]);
    expect(ids(selectGraph(data, filters(data, { status: "pending" })).pieces)).toEqual(["stale"]);
    expect(ids(selectGraph(data, filters(data, { status: "retired" })).pieces)).toEqual(["retired"]);
    expect(ids(selectGraph(data, filters(data, { status: "not_published" })).pieces)).toEqual(["draft"]);
  });

  it("adds document nodes and made from links only when documents are shown", () => {
    expect(selectGraph(data, filters(data)).documents).toEqual([]);
    const view = selectGraph(data, filters(data, { showDocuments: true }));
    expect(view.documents).toEqual([{ id: "doc1", title: "Refill policy", removed: false }]);
    const made = view.links.filter((l) => l.type === "made_from");
    expect(made.map((l) => `${l.from}>${l.to}`).sort()).toEqual([`refill_en>${docNodeId("doc1")}`, `refill_es>${docNodeId("doc1")}`]);
  });

  it("returns nothing when a filter leaves nothing, for the empty state", () => {
    const view = selectGraph(data, filters(data, { area: "Pharmacy|Pricing", language: "es" }));
    expect(view.pieces).toEqual([]);
    expect(view.links).toEqual([]);
  });

  it("caps one topic area so the default view stays readable, but not Show all", () => {
    const many = Array.from({ length: AREA_CAP + 5 }, (_, i) => row(`p${String(i).padStart(3, "0")}`, { intentIds: ["rx_refill"] }));
    const big = buildGraphData(input({ units: many, edges: [] }));
    const capped = selectGraph(big, filters(big));
    expect(capped.pieces).toHaveLength(AREA_CAP);
    expect(capped.hidden).toBe(5);
    expect(selectGraph(big, filters(big, { area: null })).pieces).toHaveLength(AREA_CAP + 5);
  });

  it("stays quick for a few hundred pieces", () => {
    const many = Array.from({ length: 400 }, (_, i) => row(`n${i}`, { intentIds: [intents[i % 3].id], variantGroupId: `g${Math.floor(i / 2)}`, language: i % 2 ? "es" : "en" }));
    const edges = many.slice(1).map((u, i) => edge(u.id, many[i].id, "uses"));
    const started = performance.now();
    const big = buildGraphData(input({ units: many, edges }));
    const view = selectGraph(big, filters(big, { area: null }));
    expect(view.pieces).toHaveLength(400);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("shows a searched piece by changing the topic area, never the status filter", () => {
    // In another area: switch to its own area.
    expect(filtersToShow(data, filters(data), "cost")).toMatchObject({ area: "Pharmacy|Pricing", status: "current" });
    // Already drawn: nothing changes.
    expect(filtersToShow(data, filters(data), "refill_en")).toEqual(filters(data));
    // Hidden by the language filter: widen to both languages.
    expect(filtersToShow(data, filters(data, { language: "es" }), "refill_en")).toMatchObject({ language: "both", status: "current" });
    // Hidden by the status filter: say so (null) rather than change it.
    expect(filtersToShow(data, filters(data), "retired")).toBeNull();
    expect(filtersToShow(data, filters(data, { status: "live" }), "draft")).toBeNull();
  });

  it("names a status option the viewer actually has when the status filter hides a piece", () => {
    const options = (consumer: boolean) => (consumer ? CONSUMER_STATUS_FILTERS : STATUS_FILTERS).map((s) => GRAPH_SCREEN.statusOptions[s]);
    const consumer = GRAPH_SCREEN.hiddenByStatus("Refill", true);
    const other = GRAPH_SCREEN.hiddenByStatus("Refill", false);
    expect(consumer).toBe(`Choose ${GRAPH_SCREEN.statusOptions.current} in Status to see Refill. The current status filter hides it.`);
    expect(other).toBe(`Choose ${GRAPH_SCREEN.statusOptions.all} in Status to see Refill. The current status filter hides it.`);
    expect(options(true)).toContain(GRAPH_SCREEN.statusOptions.current);
    expect(options(true)).not.toContain(GRAPH_SCREEN.statusOptions.all);
    expect(options(false)).toContain(GRAPH_SCREEN.statusOptions.all);
  });

  it("reaches a piece left out by the area cap through Show all, keeping the status filter", () => {
    const many = Array.from({ length: AREA_CAP + 5 }, (_, i) => row(`p${String(i).padStart(3, "0")}`, { intentIds: ["rx_refill"] }));
    const big = buildGraphData(input({ units: many, edges: [] }));
    const last = `p${String(AREA_CAP + 4).padStart(3, "0")}`;
    expect(selectGraph(big, filters(big)).pieces.some((p) => p.id === last)).toBe(false);
    const next = filtersToShow(big, filters(big), last)!;
    expect(next).toMatchObject({ area: null, status: "current" });
    expect(selectGraph(big, next).pieces.some((p) => p.id === last)).toBe(true);
  });

  it("does not offer a topic area whose pieces are all retired", () => {
    const units = [row("a", { intentIds: ["rx_refill"] }), row("b", { intentIds: ["rx_cost"], status: "retired" })];
    expect(buildGraphData(input({ units, edges: [] })).areas.map((a) => a.key)).toEqual(["Pharmacy|Prescriptions"]);
  });

  it("finds pieces by title words, best match first", () => {
    expect(searchPieces(data.pieces, "prescription").map((p) => p.id)).toEqual(["cost", "new_rx", "refill_en"]);
    expect(searchPieces(data.pieces, "refill prescription").map((p) => p.id)).toEqual(["refill_en"]);
    expect(searchPieces(data.pieces, "  ")).toEqual([]);
  });

  it("lists a node's links in both directions", () => {
    const view = selectGraph(data, filters(data));
    expect(linksOf("disclaimer", view.links)).toEqual([{ type: "requires_disclaimer", direction: "in", other: "refill_en" }]);
  });
});

describe("Knowledge Graph loader", () => {
  const WS = "graph_loader_ws";

  beforeAll(async () => {
    const p = ws(WS);
    for (const u of fixture()) {
      const { id, ...doc } = u;
      await store.set(p.unit(id), doc);
    }
    for (const [i, e] of EDGES.entries()) await store.set(p.edge(`e${i}`), e);
    for (const i of intents) {
      const { id, ...doc } = i;
      await store.set(`${p.intents()}/${id}`, doc);
    }
    await store.set(p.source("doc1"), { title: "Refill policy", status: "ready" });
    // The cost article's review date passed and articles go offline after the grace period.
    await store.update(p.unit("cost"), { reviewBy: PAST });
    await store.set(p.reviewSettings(), { onOverdue: { article: "offline_after_grace", task: "flag", script: "flag" }, graceDays: 0 });
  });

  it("reads once with the library's rules: advocates never see a stopped piece", async () => {
    const consumer = await loadGraphData(WS, true);
    expect(ids(consumer.pieces)).toEqual(["disclaimer", "new_rx", "refill_en", "refill_es", "stale"]);
    const author = await loadGraphData(WS, false);
    expect(author.pieces.find((p) => p.id === "cost")!.serving).toBe("stopped");
    expect(author.documents).toEqual([{ id: "doc1", title: "Refill policy", removed: false }]);
  });
});
