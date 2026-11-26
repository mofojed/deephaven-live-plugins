import type { GraphEdge } from './QueryGraphTypes';

export interface LayoutOptions {
  nodeWidth: number;
  nodeHeight: number;
  columnGap: number;
  rowGap: number;
  /** Number of barycenter ordering sweeps. */
  sweeps: number;
}

export const DEFAULT_LAYOUT_OPTIONS: LayoutOptions = {
  nodeWidth: 210,
  nodeHeight: 58,
  columnGap: 70,
  rowGap: 18,
  sweeps: 6,
};

export interface Point {
  x: number;
  y: number;
}

export interface GraphLayout {
  /** Top-left corner of each node. */
  positions: Map<string, Point>;
  /** Node ids per layer (column), in display order. */
  layers: string[][];
  width: number;
  height: number;
}

const collator = new Intl.Collator(undefined, { numeric: true });

function average(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/**
 * Lay out a DAG left to right: each node's column is the length of the longest path
 * from a source, and nodes within a column are ordered with barycenter sweeps to
 * reduce edge crossings. Deterministic for a given input, so the layout is stable
 * while the graph's structure is unchanged.
 */
export function computeLayout(
  nodeIds: string[],
  edges: GraphEdge[],
  options: Partial<LayoutOptions> = {}
): GraphLayout {
  const opts = { ...DEFAULT_LAYOUT_OPTIONS, ...options };
  const ids = [...new Set(nodeIds)].sort(collator.compare);
  const idSet = new Set(ids);
  const parents = new Map<string, string[]>(ids.map(id => [id, []]));
  const children = new Map<string, string[]>(ids.map(id => [id, []]));
  edges.forEach(({ source, target }) => {
    if (source !== target && idSet.has(source) && idSet.has(target)) {
      parents.get(target)?.push(source);
      children.get(source)?.push(target);
    }
  });

  // Longest-path layering over a topological order (Kahn's algorithm).
  const layerOf = new Map<string, number>();
  const indegree = new Map(ids.map(id => [id, parents.get(id)?.length ?? 0]));
  const queue = ids.filter(id => indegree.get(id) === 0);
  queue.forEach(id => layerOf.set(id, 0));
  for (let i = 0; i < queue.length; i += 1) {
    const id = queue[i];
    const layer = layerOf.get(id) ?? 0;
    children.get(id)?.forEach(child => {
      layerOf.set(child, Math.max(layerOf.get(child) ?? 0, layer + 1));
      const remaining = (indegree.get(child) ?? 0) - 1;
      indegree.set(child, remaining);
      if (remaining === 0) {
        queue.push(child);
      }
    });
  }
  // Defensive: nodes on a cycle never reach indegree 0; put them in a final column.
  const maxLayer = Math.max(0, ...layerOf.values());
  ids.forEach(id => {
    if (!layerOf.has(id)) {
      layerOf.set(id, maxLayer + 1);
    }
  });

  const layerCount =
    Math.max(0, ...layerOf.values()) + (ids.length > 0 ? 1 : 0);
  const layers: string[][] = Array.from({ length: layerCount }, () => []);
  ids.forEach(id => layers[layerOf.get(id) ?? 0].push(id));

  const orderOf = new Map<string, number>();
  const indexLayers = (): void => {
    layers.forEach(layer => layer.forEach((id, i) => orderOf.set(id, i)));
  };
  indexLayers();

  const sortByNeighbors = (
    layer: string[],
    neighbors: Map<string, string[]>
  ): void => {
    const keyed = layer.map((id, i) => ({
      id,
      key:
        average(
          (neighbors.get(id) ?? [])
            .filter(n => orderOf.has(n))
            .map(n => orderOf.get(n) ?? 0)
        ) ?? i,
      i,
    }));
    keyed.sort((a, b) => a.key - b.key || a.i - b.i);
    keyed.forEach(({ id }, i) => {
      // eslint-disable-next-line no-param-reassign
      layer[i] = id;
      orderOf.set(id, i);
    });
  };

  for (let sweep = 0; sweep < opts.sweeps; sweep += 1) {
    if (sweep % 2 === 0) {
      for (let l = 1; l < layers.length; l += 1) {
        sortByNeighbors(layers[l], parents);
      }
    } else {
      for (let l = layers.length - 2; l >= 0; l -= 1) {
        sortByNeighbors(layers[l], children);
      }
    }
  }

  const rowHeight = opts.nodeHeight + opts.rowGap;
  const tallest = Math.max(0, ...layers.map(layer => layer.length));
  const positions = new Map<string, Point>();
  layers.forEach((layer, l) => {
    const offset = ((tallest - layer.length) * rowHeight) / 2;
    layer.forEach((id, i) => {
      positions.set(id, {
        x: l * (opts.nodeWidth + opts.columnGap),
        y: offset + i * rowHeight,
      });
    });
  });

  return {
    positions,
    layers,
    width:
      layers.length > 0
        ? layers.length * (opts.nodeWidth + opts.columnGap) - opts.columnGap
        : 0,
    height: tallest > 0 ? tallest * rowHeight - opts.rowGap : 0,
  };
}

/** A stable key for a graph's structure, used to memoize the layout. */
export function structureKey(nodeIds: string[], edges: GraphEdge[]): string {
  return `${[...nodeIds].sort().join(',')}|${edges
    .map(e => `${e.source}>${e.target}`)
    .sort()
    .join(',')}`;
}
