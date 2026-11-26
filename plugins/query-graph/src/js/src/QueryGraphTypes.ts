export type GraphMode = 'named' | 'all';

export type NodeKind = 'op' | 'source' | 'unknown' | 'table';

export interface GraphNode {
  id: string;
  entryId: number | null;
  label: string;
  subtitle: string;
  description: string;
  callerLine: string | null;
  updateGraph: string | null;
  kind: NodeKind;
  names: string[];
  size: number | null;
  ticked: boolean;
  idle: boolean;
  /** Fraction of the interval's wall time spent in this operation. */
  usage: number;
  cpuNanos: number;
  usageNanos: number;
  rowsAdded: number;
  rowsRemoved: number;
  rowsModified: number;
  rowsPerSecond: number;
  invocations: number;
  /** Usage fraction for each recent interval, oldest first. */
  history: number[];
}

export interface GraphEdge {
  source: string;
  target: string;
}

export interface GraphMessage {
  type: 'GRAPH';
  mode: GraphMode;
  nodes: GraphNode[];
  edges: GraphEdge[];
  intervalNanos: number;
  intervalEnd: number | null;
  totalUsage: number;
  smallUpdatesUsage: number;
  missingLineage: string[];
  config: {
    reportIntervalMillis: number | null;
    minimumUpdateLogDurationNanos: number | null;
  };
  warnings: string[];
}

export interface TableMessage {
  type: 'TABLE';
  name: string;
}

export interface ErrorMessage {
  type: 'ERROR';
  message: string;
}

export type ServerMessage = GraphMessage | TableMessage | ErrorMessage;
