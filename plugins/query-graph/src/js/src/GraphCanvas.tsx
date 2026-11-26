import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { GraphEdge, GraphNode } from './QueryGraphTypes';
import { DEFAULT_LAYOUT_OPTIONS, type GraphLayout } from './layout';
import { formatCount, formatPercent, heat, heatColor } from './format';

const { nodeWidth: NODE_W, nodeHeight: NODE_H } = DEFAULT_LAYOUT_OPTIONS;
const MIN_ZOOM = 0.15;
const MAX_ZOOM = 3;
const FIT_PADDING = 32;

interface Transform {
  x: number;
  y: number;
  k: number;
}

export interface GraphCanvasProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  layout: GraphLayout;
  selectedId: string | null;
  /** Node ids matching the search, or null when not searching. */
  matches: Set<string> | null;
  /** Changing this value re-fits the graph to the view. */
  fitToken: number;
  onSelect: (id: string | null) => void;
  onOpen: (name: string) => void;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function edgePath(
  from: { x: number; y: number },
  to: { x: number; y: number }
): string {
  const x1 = from.x + NODE_W;
  const y1 = from.y + NODE_H / 2;
  const x2 = to.x;
  const y2 = to.y + NODE_H / 2;
  const dx = Math.max(30, (x2 - x1) / 2);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
}

function statsLine(node: GraphNode): string {
  if (node.kind === 'table') {
    return node.size != null ? `${formatCount(node.size)} rows` : '';
  }
  if (node.idle) {
    return 'idle';
  }
  return `${formatPercent(node.usage)} · ${formatCount(
    node.rowsPerSecond
  )} rows/s`;
}

export function GraphCanvas({
  nodes,
  edges,
  layout,
  selectedId,
  matches,
  fitToken,
  onSelect,
  onOpen,
}: GraphCanvasProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const [transform, setTransform] = useState<Transform>({ x: 0, y: 0, k: 1 });
  const dragRef = useRef<{
    x: number;
    y: number;
    moved: boolean;
    nodeId: string | null;
  } | null>(null);
  const lastNodeId = useRef<string | null>(null);

  const fit = useCallback(() => {
    const el = containerRef.current;
    if (el == null) {
      return;
    }
    const { width, height } = el.getBoundingClientRect();
    if (width <= 0 || height <= 0 || layout.width <= 0) {
      return;
    }
    const k = Math.min(
      1.1,
      Math.max(
        MIN_ZOOM,
        Math.min(
          (width - FIT_PADDING * 2) / layout.width,
          (height - FIT_PADDING * 2) / layout.height
        )
      )
    );
    setTransform({
      k,
      x: (width - layout.width * k) / 2,
      y: (height - layout.height * k) / 2,
    });
  }, [layout]);

  useLayoutEffect(fit, [fit, fitToken]);

  useEffect(() => {
    const el = containerRef.current;
    if (el == null) {
      return undefined;
    }
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      setTransform(t => {
        const k = Math.min(
          MAX_ZOOM,
          Math.max(MIN_ZOOM, t.k * Math.exp(-event.deltaY * 0.0015))
        );
        return {
          k,
          x: mx - ((mx - t.x) * k) / t.k,
          y: my - ((my - t.y) * k) / t.k,
        };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const handlePointerDown = (event: React.PointerEvent): void => {
    if (event.button !== 0) {
      return;
    }
    // Pointer capture retargets later events to the container, so remember the node now.
    const target = (event.target as Element).closest?.('[data-node-id]');
    lastNodeId.current = target?.getAttribute('data-node-id') ?? null;
    dragRef.current = {
      x: event.clientX,
      y: event.clientY,
      moved: false,
      nodeId: target?.getAttribute('data-node-id') ?? null,
    };
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent): void => {
    const drag = dragRef.current;
    if (drag == null) {
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) {
      return;
    }
    drag.moved = true;
    drag.x = event.clientX;
    drag.y = event.clientY;
    setTransform(t => ({ ...t, x: t.x + dx, y: t.y + dy }));
  };

  const handlePointerUp = (): void => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag != null && !drag.moved) {
      onSelect(drag.nodeId);
    }
  };

  const maxUsage = Math.max(0, ...nodes.map(n => n.usage));
  const related = new Set<string>();
  if (selectedId != null) {
    related.add(selectedId);
    edges.forEach(e => {
      if (e.source === selectedId) related.add(e.target);
      if (e.target === selectedId) related.add(e.source);
    });
  }
  const nodeById = new Map(nodes.map(n => [n.id, n]));

  return (
    <div
      ref={containerRef}
      className="qg-canvas"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
      onDoubleClick={() => {
        const node =
          lastNodeId.current != null
            ? nodeById.get(lastNodeId.current)
            : undefined;
        if (node != null && node.names.length > 0) {
          onOpen(node.names[0]);
        }
      }}
    >
      <svg width="100%" height="100%">
        <defs>
          <marker
            id="qg-arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0 L 10 5 L 0 10 z" className="qg-arrow" />
          </marker>
        </defs>
        <g
          transform={`translate(${transform.x},${transform.y}) scale(${transform.k})`}
        >
          {edges.map(edge => {
            const from = layout.positions.get(edge.source);
            const to = layout.positions.get(edge.target);
            if (from == null || to == null) {
              return null;
            }
            const source = nodeById.get(edge.source);
            const classes = ['qg-edge'];
            if (source != null && !source.idle) classes.push('active');
            if (
              selectedId != null &&
              (edge.source === selectedId || edge.target === selectedId)
            ) {
              classes.push('related');
            }
            return (
              <path
                key={`${edge.source}>${edge.target}`}
                className={classes.join(' ')}
                d={edgePath(from, to)}
                markerEnd="url(#qg-arrow)"
              />
            );
          })}
          {nodes.map(node => {
            const pos = layout.positions.get(node.id);
            if (pos == null) {
              return null;
            }
            const classes = ['qg-node', `qg-kind-${node.kind}`];
            if (node.idle && node.kind !== 'table') classes.push('idle');
            if (node.id === selectedId) classes.push('selected');
            if (matches != null && !matches.has(node.id)) classes.push('dim');
            if (
              selectedId != null &&
              matches == null &&
              !related.has(node.id)
            ) {
              classes.push('faded');
            }
            const named = node.names.length > 0;
            const title = named ? node.names.join(', ') : node.label;
            const subtitle = named
              ? [node.label, node.subtitle].filter(Boolean).join(' · ')
              : node.subtitle;
            return (
              <g
                key={node.id}
                data-node-id={node.id}
                className={classes.join(' ')}
                transform={`translate(${pos.x},${pos.y})`}
              >
                <title>{node.description || node.label}</title>
                <rect
                  width={NODE_W}
                  height={NODE_H}
                  rx={6}
                  style={{
                    stroke: node.idle
                      ? undefined
                      : heatColor(heat(node.usage, maxUsage)),
                  }}
                />
                <rect
                  className="qg-usage-bar"
                  x={0}
                  y={NODE_H - 4}
                  height={4}
                  width={NODE_W * heat(node.usage, maxUsage)}
                  style={{ fill: heatColor(heat(node.usage, maxUsage)) }}
                />
                <text
                  className={named ? 'qg-title qg-name' : 'qg-title'}
                  x={10}
                  y={18}
                >
                  {truncate(title, named ? 22 : 26)}
                </text>
                {node.size != null && node.kind !== 'table' && (
                  <text className="qg-size" x={NODE_W - 10} y={18}>
                    {formatCount(node.size)}
                  </text>
                )}
                <text className="qg-sub" x={10} y={34}>
                  {truncate(subtitle, 32)}
                </text>
                <text className="qg-stats" x={10} y={49}>
                  {statsLine(node)}
                </text>
                {node.ticked && (
                  <circle
                    key={`${node.id}-tick-${Date.now()}`}
                    className="qg-tick"
                    cx={NODE_W - 8}
                    cy={NODE_H - 14}
                    r={4}
                  />
                )}
              </g>
            );
          })}
        </g>
      </svg>
      <div className="qg-zoom">{Math.round(transform.k * 100)}%</div>
    </div>
  );
}

export default GraphCanvas;
