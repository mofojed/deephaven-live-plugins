import React from 'react';
import type { GraphEdge, GraphNode } from './QueryGraphTypes';
import { formatCount, formatNanos, formatPercent } from './format';
import Sparkline from './Sparkline';

export interface NodeDetailsProps {
  node: GraphNode;
  nodes: GraphNode[];
  edges: GraphEdge[];
  onSelect: (id: string | null) => void;
  onOpen: (name: string) => void;
}

const KIND_LABELS: Record<GraphNode['kind'], string> = {
  op: 'Operation',
  source: 'Source',
  unknown: 'Operation (not yet logged)',
  table: 'Table without update graph entry',
};

function NodeLink({
  node,
  onSelect,
}: {
  node: GraphNode;
  onSelect: (id: string) => void;
}): JSX.Element {
  return (
    <button
      type="button"
      className="qg-link"
      onClick={() => onSelect(node.id)}
      title={node.description}
    >
      {node.names.length > 0 ? `${node.names.join(', ')} · ` : ''}
      {node.label}
      {node.subtitle !== '' ? ` ${node.subtitle}` : ''}
    </button>
  );
}

export function NodeDetails({
  node,
  nodes,
  edges,
  onSelect,
  onOpen,
}: NodeDetailsProps): JSX.Element {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const upstream = edges
    .filter(e => e.target === node.id)
    .map(e => byId.get(e.source))
    .filter((n): n is GraphNode => n != null);
  const downstream = edges
    .filter(e => e.source === node.id)
    .map(e => byId.get(e.target))
    .filter((n): n is GraphNode => n != null);

  return (
    <div className="qg-details">
      <div className="qg-details-header">
        <div>
          <div className="qg-details-title">
            {node.names.length > 0 ? node.names.join(', ') : node.label}
          </div>
          <div className="qg-muted">
            {KIND_LABELS[node.kind]}
            {node.entryId != null ? ` · entry #${node.entryId}` : ''}
            {node.updateGraph != null && node.updateGraph !== ''
              ? ` · ${node.updateGraph}`
              : ''}
          </div>
        </div>
        <button
          type="button"
          className="qg-button"
          aria-label="Close details"
          onClick={() => onSelect(null)}
        >
          ×
        </button>
      </div>

      {node.names.map(name => (
        <button
          key={name}
          type="button"
          className="qg-button qg-open"
          onClick={() => onOpen(name)}
        >
          Open {name}
        </button>
      ))}

      {node.description && (
        <pre className="qg-description">{node.description}</pre>
      )}
      {node.callerLine != null &&
        node.callerLine !== '' &&
        node.callerLine !== 'Internal' && (
          <div className="qg-muted">Created at {node.callerLine}</div>
        )}

      {node.kind !== 'table' && (
        <>
          <h4>Last interval</h4>
          <table className="qg-stats-table">
            <tbody>
              <tr>
                <th>Update time</th>
                <td>
                  {formatPercent(node.usage)} ({formatNanos(node.usageNanos)})
                </td>
              </tr>
              <tr>
                <th>CPU</th>
                <td>{formatNanos(node.cpuNanos)}</td>
              </tr>
              <tr>
                <th>Rows/s</th>
                <td>{formatCount(node.rowsPerSecond)}</td>
              </tr>
              <tr>
                <th>Added / removed / modified</th>
                <td>
                  {formatCount(node.rowsAdded)} /{' '}
                  {formatCount(node.rowsRemoved)} /{' '}
                  {formatCount(node.rowsModified)}
                </td>
              </tr>
              <tr>
                <th>Invocations</th>
                <td>{formatCount(node.invocations)}</td>
              </tr>
              {node.size != null && (
                <tr>
                  <th>Table size</th>
                  <td>{formatCount(node.size)} rows</td>
                </tr>
              )}
            </tbody>
          </table>
          {node.history.length > 1 && (
            <>
              <h4>Update time, last {node.history.length} intervals</h4>
              <Sparkline values={node.history} />
            </>
          )}
        </>
      )}

      {upstream.length > 0 && (
        <>
          <h4>Inputs</h4>
          {upstream.map(n => (
            <NodeLink key={n.id} node={n} onSelect={onSelect} />
          ))}
        </>
      )}
      {downstream.length > 0 && (
        <>
          <h4>Outputs</h4>
          {downstream.map(n => (
            <NodeLink key={n.id} node={n} onSelect={onSelect} />
          ))}
        </>
      )}
    </div>
  );
}

export default NodeDetails;
