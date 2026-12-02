"use client";

import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import { select } from "d3-selection";
import { zoom, zoomIdentity, zoomTransform, type ZoomBehavior } from "d3-zoom";
import { Ban, Clock, Minus, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { GRAPH_SCREEN } from "@/lib/copy/graph";
import { DASHED_EDGES, docNodeId, type EdgeType, type GraphView, type LinkType } from "@/lib/studio/graph";
import { cn } from "@/lib/utils";
import { LINK_COLORS, TYPE_COLORS, isDimmed, truncate } from "./style";

/**
 * The drawing of the Knowledge Graph (decision log 2026-12-01): d3-force lays the nodes out once per change of
 * nodes or links (no animation loop), and d3-zoom handles pan and zoom with mouse, wheel and touch. Drawn as SVG
 * so nodes stay crisp and are easy to hit. Loaded only on this route, in the browser.
 */

type Node = SimulationNodeDatum & { id: string; kind: "piece" | "document"; r: number };
type Link = SimulationLinkDatum<Node> & { id: string; type: LinkType };

const PIECE_R = 9;
const DOC_R = 15;
const LABEL_MAX = 24;
const SCALE_EXTENT: [number, number] = [0.15, 4];

type Positions = Map<string, { x: number; y: number }>;

/** `remembered` keeps positions between filter changes, so nodes that stay do not jump to new places. */
function layout(view: GraphView, remembered: Positions): { nodes: Node[]; links: Link[] } {
  const nodes: Node[] = [
    ...view.pieces.map((p) => ({ id: p.id, kind: "piece" as const, r: PIECE_R, ...remembered.get(p.id) })),
    ...view.documents.map((d) => ({ id: docNodeId(d.id), kind: "document" as const, r: DOC_R, ...remembered.get(docNodeId(d.id)) })),
  ];
  const links: Link[] = view.links.map((l) => ({ id: l.id, type: l.type, source: l.from, target: l.to }));
  const known = nodes.filter((n) => n.x !== undefined).length;
  const sim = forceSimulation<Node, Link>(nodes)
    .force("link", forceLink<Node, Link>(links).id((n) => n.id).distance((l) => (l.type === "made_from" ? 120 : 110)).strength(0.5))
    .force("charge", forceManyBody<Node>().strength(-420).distanceMax(600))
    .force("collide", forceCollide<Node>().radius((n) => n.r + 36).strength(0.9))
    // Weak pull to the centre keeps pieces without links near the rest.
    .force("x", forceX<Node>(0).strength(0.07))
    .force("y", forceY<Node>(0).strength(0.07))
    .stop();
  // Mostly known positions settle quickly; a fresh layout runs the full cooling schedule.
  if (known > nodes.length / 2) sim.alpha(0.3);
  const ticks = Math.ceil(Math.log(sim.alphaMin()) / Math.log(1 - sim.alphaDecay()));
  sim.tick(ticks);
  for (const n of nodes) remembered.set(n.id, { x: n.x ?? 0, y: n.y ?? 0 });
  return { nodes, links };
}

/** Where a line should end so it meets the edge of the node, not its centre. */
function trimmed(a: Node, b: Node, endGap: number) {
  const dx = (b.x ?? 0) - (a.x ?? 0);
  const dy = (b.y ?? 0) - (a.y ?? 0);
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  return {
    x1: (a.x ?? 0) + ux * a.r,
    y1: (a.y ?? 0) + uy * a.r,
    x2: (b.x ?? 0) - ux * (b.r + endGap),
    y2: (b.y ?? 0) - uy * (b.r + endGap),
  };
}

function Shape({ kind, type, r, fill, stroke, dashed }: { kind: Node["kind"]; type?: string; r: number; fill: string; stroke: string; dashed?: boolean }) {
  const common = { fill, stroke, strokeWidth: 2, strokeDasharray: dashed ? "3 2" : undefined };
  if (kind === "document") return <rect x={-r} y={-r * 0.8} width={r * 2} height={r * 1.6} rx={3} {...common} />;
  if (type === "task") return <rect x={-r * 0.85} y={-r * 0.85} width={r * 1.7} height={r * 1.7} rx={2.5} {...common} />;
  if (type === "script") return <polygon points={`0,${-r * 1.15} ${r * 1.15},0 0,${r * 1.15} ${-r * 1.15},0`} {...common} />;
  return <circle r={r} {...common} />;
}

export default function GraphCanvas({
  view,
  label,
  selectedId,
  onSelect,
  focusRequest,
  resetToken,
}: {
  view: GraphView;
  label: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Centre this node; `n` changes with every request so the same node can be centred again. */
  focusRequest: { id: string; n: number } | null;
  /** Changes when Reset view is pressed. */
  resetToken: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const layerRef = useRef<SVGGElement>(null);
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);

  // Positions live as long as this drawing, so they never carry over to another workspace or visit.
  const [remembered] = useState<Positions>(() => new Map());
  const { nodes, links } = useMemo(() => layout(view, remembered), [view, remembered]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const pieces = useMemo(() => new Map(view.pieces.map((p) => [p.id, p])), [view]);
  const docs = useMemo(() => new Map(view.documents.map((d) => [docNodeId(d.id), d])), [view]);

  // Hovering wins; otherwise the selected node's neighbourhood stays highlighted.
  const focusId = hovered ?? (selectedId && byId.has(selectedId) ? selectedId : null);
  const near = useMemo(() => {
    if (!focusId) return null;
    const set = new Set([focusId]);
    for (const l of view.links) {
      if (l.from === focusId) set.add(l.to);
      if (l.to === focusId) set.add(l.from);
    }
    return set;
  }, [focusId, view.links]);

  const fit = useMemo(
    () => () => {
      const svg = svgRef.current;
      const z = zoomRef.current;
      if (!svg || !z || nodes.length === 0) return;
      const { width, height } = svg.getBoundingClientRect();
      const xs = nodes.map((n) => n.x ?? 0);
      const ys = nodes.map((n) => n.y ?? 0);
      const pad = 48;
      const minX = Math.min(...xs) - pad;
      const maxX = Math.max(...xs) + pad;
      const minY = Math.min(...ys) - pad;
      const maxY = Math.max(...ys) + pad + 16;
      const k = Math.min(1.2, Math.max(SCALE_EXTENT[0], Math.min(width / (maxX - minX), height / (maxY - minY))));
      const t = zoomIdentity.translate(width / 2 - (k * (minX + maxX)) / 2, height / 2 - (k * (minY + maxY)) / 2).scale(k);
      select(svg).call(z.transform, t);
    },
    [nodes],
  );

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const z = zoom<SVGSVGElement, unknown>()
      .scaleExtent(SCALE_EXTENT)
      .on("zoom", (event) => layerRef.current?.setAttribute("transform", event.transform.toString()));
    zoomRef.current = z;
    select(svg).call(z).on("dblclick.zoom", null);
    return () => {
      select(svg).on(".zoom", null);
      zoomRef.current = null;
    };
  }, []);

  // A new set of nodes is fitted to the view once laid out.
  useEffect(() => fit(), [fit]);

  // Reset view: fit again (skipped on mount, where the fit above already ran).
  const resetSeen = useRef(resetToken);
  useEffect(() => {
    if (resetSeen.current === resetToken) return;
    resetSeen.current = resetToken;
    fit();
  }, [resetToken, fit]);

  // Centre a piece chosen in search or the side panel, once it is laid out. Each request is handled once.
  const focusSeen = useRef<number | null>(null);
  useEffect(() => {
    const svg = svgRef.current;
    const z = zoomRef.current;
    const n = focusRequest ? byId.get(focusRequest.id) : undefined;
    if (!focusRequest || !svg || !z || !n || focusSeen.current === focusRequest.n) return;
    focusSeen.current = focusRequest.n;
    const { width, height } = svg.getBoundingClientRect();
    const k = Math.max(1.2, Math.min(2, zoomTransform(svg).k));
    select(svg).call(z.transform, zoomIdentity.translate(width / 2 - k * (n.x ?? 0), height / 2 - k * (n.y ?? 0)).scale(k));
  }, [focusRequest, byId]);

  const zoomBy = (factor: number) => {
    const svg = svgRef.current;
    const z = zoomRef.current;
    if (svg && z) select(svg).call(z.scaleBy, factor);
  };

  const markerTypes = [...new Set(links.map((l) => l.type))].filter((t) => t !== "made_from");

  return (
    <div className="relative">
      <svg
        ref={svgRef}
        role="img"
        aria-label={label}
        data-testid="graph-canvas"
        className="block h-[min(70vh,640px)] min-h-96 w-full touch-none rounded-lg border border-line bg-surface select-none"
      >
        <defs>
          {markerTypes.map((t) => (
            <marker key={t} id={`arrow-${t}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill={LINK_COLORS[t]} />
            </marker>
          ))}
        </defs>
        <g ref={layerRef}>
          <g>
            {links.map((l) => {
              const a = l.source as Node;
              const b = l.target as Node;
              const arrow = l.type !== "made_from";
              const c = trimmed(a, b, arrow ? 3 : 0);
              const lit = !near || (near.has(a.id) && near.has(b.id) && (a.id === focusId || b.id === focusId));
              return (
                <line
                  key={l.id}
                  {...c}
                  data-testid="graph-link"
                  data-type={l.type}
                  stroke={LINK_COLORS[l.type]}
                  strokeWidth={lit && near ? 2.25 : 1.5}
                  strokeDasharray={l.type === "made_from" ? "1 4" : DASHED_EDGES.has(l.type as EdgeType) ? "6 4" : undefined}
                  strokeLinecap="round"
                  markerEnd={arrow ? `url(#arrow-${l.type})` : undefined}
                  opacity={lit ? 0.9 : 0.12}
                >
                  <title>{GRAPH_SCREEN.linkLabels[l.type]}</title>
                </line>
              );
            })}
          </g>
          <g>
            {nodes.map((n) => {
              const piece = pieces.get(n.id);
              const doc = docs.get(n.id);
              const title = piece?.title ?? doc?.title ?? "";
              const dimmed = piece ? isDimmed(piece.serving) : Boolean(doc?.removed);
              const lit = !near || near.has(n.id);
              const color = piece ? TYPE_COLORS[piece.type] : "var(--ink-muted)";
              const hollow = piece?.serving === "not_published";
              const selected = n.id === selectedId;
              const stopped = piece && (piece.serving === "offline" || piece.serving === "stopped" || piece.serving === "retired");
              return (
                <g
                  key={n.id}
                  transform={`translate(${n.x ?? 0},${n.y ?? 0})`}
                  data-testid="graph-node"
                  data-id={n.id}
                  data-kind={n.kind}
                  data-serving={piece?.serving}
                  data-selected={selected || undefined}
                  className="cursor-pointer"
                  opacity={lit ? (dimmed ? 0.5 : 1) : 0.15}
                  onPointerEnter={() => setHovered(n.id)}
                  onPointerLeave={() => setHovered((h) => (h === n.id ? null : h))}
                  onClick={() => onSelect(n.id)}
                >
                  <title>{piece?.outside ? `${title}. ${GRAPH_SCREEN.outside}` : title}</title>
                  {selected ? <circle r={n.r + 7} fill="none" stroke="var(--brand-700)" strokeWidth={2.5} /> : null}
                  {/* A larger invisible target makes small nodes easy to hit with a finger. */}
                  <circle r={Math.max(n.r + 6, 16)} fill="transparent" />
                  <Shape kind={n.kind} type={piece?.type} r={n.r} fill={hollow ? "var(--surface)" : piece ? color : "var(--canvas)"} stroke={piece ? color : "var(--ink-muted)"} dashed={piece?.outside} />
                  {stopped ? <Ban x={n.r - 2} y={-n.r - 8} width={12} height={12} strokeWidth={2.5} color="var(--status-warning)" aria-hidden="true" /> : null}
                  {piece?.serving === "pending" ? <Clock x={n.r - 2} y={-n.r - 8} width={12} height={12} strokeWidth={2.5} color="var(--status-stale)" aria-hidden="true" /> : null}
                  <text
                    y={n.r + 14}
                    textAnchor="middle"
                    className={cn("fill-ink text-[11px]", n.kind === "document" && "font-semibold", selected && "font-semibold")}
                    stroke="var(--surface)"
                    strokeWidth={3}
                    paintOrder="stroke"
                    strokeLinejoin="round"
                  >
                    {truncate(title, LABEL_MAX)}
                  </text>
                </g>
              );
            })}
          </g>
        </g>
      </svg>
      <div className="absolute right-3 bottom-3 flex flex-col gap-1">
        <button type="button" onClick={() => zoomBy(1.4)} aria-label={GRAPH_SCREEN.zoomIn} title={GRAPH_SCREEN.zoomIn} className={zoomButton}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" onClick={() => zoomBy(1 / 1.4)} aria-label={GRAPH_SCREEN.zoomOut} title={GRAPH_SCREEN.zoomOut} className={zoomButton}>
          <Minus size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

const zoomButton =
  "flex size-8 items-center justify-center rounded-md border border-line-strong bg-surface text-ink-secondary hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700";

