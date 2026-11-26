import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { LayoutManagerContext, emitPanelOpen } from '@deephaven/dashboard';
import { useApi } from '@deephaven/jsapi-bootstrap';
import type { dh } from '@deephaven/jsapi-types';
import Log from '@deephaven/log';
import type { WidgetComponentProps } from '@deephaven/plugin';
import GraphCanvas from './GraphCanvas';
import NodeDetails from './NodeDetails';
import { computeLayout, structureKey, type GraphLayout } from './layout';
import { searchNodes } from './search';
import { formatPercent } from './format';
import type { GraphMessage, GraphMode, ServerMessage } from './QueryGraphTypes';

const log = Log.module('@deephaven/js-plugin-query-graph.QueryGraphView');

export function QueryGraphView({
  fetch,
}: WidgetComponentProps<dh.Widget>): JSX.Element {
  const dh = useApi();
  const layoutManager = useContext(LayoutManagerContext);
  const widgetRef = useRef<dh.Widget | null>(null);
  const [graph, setGraph] = useState<GraphMessage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<GraphMode | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [fitToken, setFitToken] = useState(0);
  const [showWarnings, setShowWarnings] = useState(true);

  const openTable = useCallback(
    (name: string, exported: dh.WidgetExportedObject | undefined) => {
      if (exported == null) {
        setError(`Could not open ${name}`);
        return;
      }
      if (layoutManager == null) {
        setError(
          `Open ${name} from the console: no dashboard is available here`
        );
        exported.close();
        return;
      }
      emitPanelOpen(layoutManager.eventHub, {
        widget: { type: exported.type ?? 'Table', name },
        fetch: () => exported.fetch(),
      });
    },
    [layoutManager]
  );

  const handleMessage = useCallback(
    (text: string, exported: dh.WidgetExportedObject[]) => {
      let message: ServerMessage;
      try {
        message = JSON.parse(text);
      } catch (e) {
        log.warn('Ignoring malformed message', e);
        return;
      }
      if (message.type === 'GRAPH') {
        setGraph(message);
        setMode(m => m ?? message.mode);
      } else if (message.type === 'TABLE') {
        openTable(message.name, exported[0]);
      } else if (message.type === 'ERROR') {
        setError(message.message);
      }
    },
    [openTable]
  );

  useEffect(() => {
    let cancelled = false;
    let removeListener: (() => void) | undefined;
    let widget: dh.Widget | undefined;
    async function connect(): Promise<void> {
      widget = await fetch();
      if (cancelled) {
        widget.close();
        return;
      }
      widgetRef.current = widget;
      removeListener = widget.addEventListener<dh.Widget>(
        dh.Widget.EVENT_MESSAGE,
        ({ detail }) =>
          handleMessage(detail.getDataAsString(), detail.exportedObjects)
      );
      handleMessage(widget.getDataAsString(), widget.exportedObjects);
    }
    connect().catch(e => {
      log.error('Failed to connect', e);
      setError(`Failed to load the query graph: ${e}`);
    });
    return () => {
      cancelled = true;
      removeListener?.();
      widget?.close();
      widgetRef.current = null;
    };
  }, [dh, fetch, handleMessage]);

  const send = useCallback((message: Record<string, unknown>) => {
    widgetRef.current?.sendMessage(JSON.stringify(message), []);
  }, []);

  const changeMode = (newMode: GraphMode): void => {
    setMode(newMode);
    setSelectedId(null);
    send({ type: 'MODE', mode: newMode });
  };

  const requestOpen = useCallback(
    (name: string) => send({ type: 'OPEN', name }),
    [send]
  );

  const nodes = useMemo(() => graph?.nodes ?? [], [graph]);
  const edges = useMemo(() => graph?.edges ?? [], [graph]);
  const key = structureKey(
    nodes.map(n => n.id),
    edges
  );
  // Only re-layout (and re-fit) when the structure changes, not on every stats tick.
  const layoutCache = useRef<{ key: string; layout: GraphLayout } | null>(null);
  if (layoutCache.current?.key !== key) {
    layoutCache.current = {
      key,
      layout: computeLayout(
        nodes.map(n => n.id),
        edges
      ),
    };
  }
  const { layout } = layoutCache.current;

  const matches = useMemo(() => searchNodes(nodes, query), [nodes, query]);
  const selected = nodes.find(n => n.id === selectedId) ?? null;
  const currentMode = mode ?? graph?.mode ?? 'named';

  return (
    <div className="dh-query-graph">
      <div className="qg-toolbar">
        <div className="qg-segmented" role="group" aria-label="Graph scope">
          <button
            type="button"
            className={`qg-button ${currentMode === 'named' ? 'active' : ''}`}
            onClick={() => changeMode('named')}
          >
            Named tables
          </button>
          <button
            type="button"
            className={`qg-button ${currentMode === 'all' ? 'active' : ''}`}
            onClick={() => changeMode('all')}
          >
            All operations
          </button>
        </div>
        <input
          className="qg-search"
          type="search"
          placeholder="Search operations"
          aria-label="Search operations"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && matches != null && matches.size > 0) {
              setSelectedId([...matches][0]);
            }
          }}
        />
        <button
          type="button"
          className="qg-button"
          onClick={() => setFitToken(t => t + 1)}
        >
          Fit
        </button>
        <div className="qg-summary">
          {graph != null && (
            <>
              {nodes.length} nodes · update graph busy{' '}
              <strong>{formatPercent(graph.totalUsage)}</strong>
              {graph.intervalNanos > 0 &&
                ` · ${(graph.intervalNanos / 1e9).toFixed(1)}s intervals`}
            </>
          )}
        </div>
      </div>
      {error != null && (
        <div className="qg-banner qg-error">
          {error}
          <button
            type="button"
            className="qg-button"
            onClick={() => setError(null)}
          >
            Dismiss
          </button>
        </div>
      )}
      {graph != null && graph.warnings.length > 0 && showWarnings && (
        <div className="qg-banner qg-warning">
          <ul>
            {graph.warnings.map(w => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          <button
            type="button"
            className="qg-button"
            onClick={() => setShowWarnings(false)}
          >
            Hide
          </button>
        </div>
      )}
      <div className="qg-main">
        {graph == null && <div className="qg-empty">Loading…</div>}
        {graph != null && nodes.length === 0 && (
          <div className="qg-empty">
            {currentMode === 'named'
              ? 'No ticking named tables yet. Create some tables, or switch to All operations.'
              : 'No operations have been logged yet.'}
          </div>
        )}
        {nodes.length > 0 && (
          <GraphCanvas
            nodes={nodes}
            edges={edges}
            layout={layout}
            selectedId={selectedId}
            matches={matches}
            fitToken={fitToken}
            onSelect={setSelectedId}
            onOpen={requestOpen}
          />
        )}
        {selected != null && (
          <NodeDetails
            node={selected}
            nodes={nodes}
            edges={edges}
            onSelect={setSelectedId}
            onOpen={requestOpen}
          />
        )}
      </div>
    </div>
  );
}

export default QueryGraphView;
