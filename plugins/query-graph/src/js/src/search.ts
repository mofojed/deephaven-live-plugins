import type { GraphNode } from './QueryGraphTypes';

/** Nodes matching a search query, or null when the query is empty. */
export function searchNodes(
  nodes: GraphNode[],
  query: string
): Set<string> | null {
  const q = query.trim().toLowerCase();
  if (q === '') {
    return null;
  }
  return new Set(
    nodes
      .filter(n =>
        [n.label, n.subtitle, n.description, ...n.names].some(
          text => text?.toLowerCase().includes(q)
        )
      )
      .map(n => n.id)
  );
}

export default searchNodes;
