import React, { useEffect, useMemo, useReducer, useState } from 'react';
import type { IrisGridTableOptionsPageProps } from '@deephaven/iris-grid';
import type { dh as DhType } from '@deephaven/jsapi-types';
import Log from '@deephaven/log';
import { getTracker, viewportOf } from './installHeatmap';
import { type HeatMode, type TickTracker } from './TickTracker';

const log = Log.module('@deephaven/js-plugin-tick-heatmap.TickInspectorPage');
const REFRESH_MS = 1000;

function formatRate(perSecond: number): string {
  if (perSecond <= 0) {
    return '0/s';
  }
  if (perSecond >= 1000) {
    return `${(perSecond / 1000).toFixed(1)}k/s`;
  }
  return `${perSecond >= 10 ? perSecond.toFixed(0) : perSecond.toFixed(1)}/s`;
}

function formatAgo(time: number | null, now: number): string {
  if (time == null) {
    return 'no changes';
  }
  const seconds = Math.max(0, (now - time) / 1000);
  if (seconds < 1) {
    return 'just now';
  }
  if (seconds < 60) {
    return `${seconds.toFixed(0)}s ago`;
  }
  return `${(seconds / 60).toFixed(0)}m ago`;
}

function Bars({ values }: { values: number[] }): JSX.Element {
  const max = Math.max(1, ...values);
  return (
    <div className="tick-bars" aria-label="Rows added or removed per second">
      {values.map((v, i) => (
        <span
          // eslint-disable-next-line react/no-array-index-key
          key={i}
          style={{ height: `${Math.max(v > 0 ? 8 : 0, (v / max) * 100)}%` }}
          title={`${v} rows`}
        />
      ))}
    </div>
  );
}

/**
 * Subscribe to the whole table (with no columns, so only row sets are sent) and
 * record added/removed rows on the tracker while the page is open.
 */
function useTableActivity(model: unknown, tracker: TickTracker | null): void {
  useEffect(() => {
    const { table } = model as { table?: DhType.Table };
    if (
      tracker == null ||
      table == null ||
      typeof table.subscribe !== 'function'
    ) {
      return undefined;
    }
    let subscription: DhType.TableSubscription | null = null;
    let first = true;
    try {
      subscription = table.subscribe([]);
      tracker.startTableActivity(Date.now());
      subscription.addEventListener<DhType.SubscriptionTableData>(
        'updated',
        ({ detail }) => {
          // The first event is the initial snapshot, not activity.
          if (first) {
            first = false;
            return;
          }
          tracker.recordTableUpdate(
            detail.added.size,
            detail.removed.size,
            detail.fullIndex.size,
            Date.now()
          );
        }
      );
    } catch (e) {
      log.warn('Unable to subscribe to table activity', e);
    }
    return () => subscription?.close();
  }, [model, tracker]);
}

export function TickInspectorPage({
  model,
}: IrisGridTableOptionsPageProps): JSX.Element {
  const tracker = getTracker(model);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const [keyFilter, setKeyFilter] = useState('');
  useTableActivity(model, tracker);

  useEffect(() => {
    const timer = setInterval(refresh, REFRESH_MS);
    const unsubscribe = tracker?.subscribeSettings(refresh);
    return () => {
      clearInterval(timer);
      unsubscribe?.();
    };
  }, [tracker]);

  const columnNames = useMemo(() => model.columns.map(c => c.name), [model]);

  if (tracker == null) {
    return (
      <div className="tick-inspector">
        The tick inspector is not available for this table.
      </div>
    );
  }

  const now = Date.now();
  const { settings } = tracker;
  const table = tracker.tableRate(now);
  const rates = new Map(tracker.columnRates(now).map(r => [r.column, r]));
  const visible = new Set<number>();
  viewportOf(model)?.rows[0]?.data.forEach((_, column) => {
    if (typeof column === 'number') visible.add(column);
  });
  rates.forEach((_, column) => visible.add(column));
  const columns = [...visible]
    .map(column => ({
      column,
      name: columnNames[column] ?? `#${column}`,
      rate: rates.get(column)?.changesPerSecond ?? 0,
      last: rates.get(column)?.lastChange ?? null,
    }))
    .sort((a, b) => b.rate - a.rate || a.name.localeCompare(b.name));
  const maxRate = Math.max(0.1, ...columns.map(c => c.rate));
  const filteredKeys = columnNames.filter(name =>
    name.toLowerCase().includes(keyFilter.toLowerCase())
  );

  const toggleKey = (name: string): void => {
    const keys = settings.keyColumns.includes(name)
      ? settings.keyColumns.filter(k => k !== name)
      : [...settings.keyColumns, name];
    tracker.setSettings({ keyColumns: keys });
  };

  return (
    <div className="tick-inspector">
      <section>
        <h6>Heatmap</h6>
        <label className="tick-row">
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={e => tracker.setSettings({ enabled: e.target.checked })}
          />
          Highlight changes as they tick
        </label>
        <div className="tick-row" role="radiogroup" aria-label="Highlight">
          {(['cells', 'rows'] as HeatMode[]).map(mode => (
            <label key={mode}>
              <input
                type="radio"
                name="tick-mode"
                checked={settings.mode === mode}
                onChange={() => tracker.setSettings({ mode })}
              />
              {mode === 'cells' ? 'Changed cells' : 'Whole rows'}
            </label>
          ))}
        </div>
        <label className="tick-row">
          <input
            type="checkbox"
            checked={settings.upDown}
            onChange={e => tracker.setSettings({ upDown: e.target.checked })}
          />
          Green up / red down for numbers
        </label>
        <label className="tick-row tick-slider">
          Fade after{' '}
          {(settings.decayMs / 1000).toFixed(settings.decayMs < 1000 ? 2 : 1)}s
          <input
            type="range"
            min={250}
            max={10000}
            step={250}
            value={settings.decayMs}
            onChange={e =>
              tracker.setSettings({ decayMs: Number(e.target.value) })
            }
          />
        </label>
        <details className="tick-keys">
          <summary>
            Row identity:{' '}
            {settings.keyColumns.length > 0
              ? settings.keyColumns.join(', ')
              : 'position'}
          </summary>
          <p className="tick-muted">
            Pick key columns so highlights follow rows as they move. Without
            keys, rows are identified by position.
          </p>
          <input
            type="search"
            className="tick-filter"
            placeholder="Filter columns"
            value={keyFilter}
            onChange={e => setKeyFilter(e.target.value)}
          />
          <div className="tick-key-list">
            {filteredKeys.map(name => (
              <label key={name} className="tick-row">
                <input
                  type="checkbox"
                  checked={settings.keyColumns.includes(name)}
                  onChange={() => toggleKey(name)}
                />
                {name}
              </label>
            ))}
          </div>
        </details>
      </section>

      <section>
        <h6>Table activity</h6>
        <div className="tick-stats">
          <div>
            <strong>{table.size ?? '–'}</strong>
            <span>rows</span>
          </div>
          <div>
            <strong>{formatRate(table.addedPerSecond)}</strong>
            <span>added</span>
          </div>
          <div>
            <strong>{formatRate(table.removedPerSecond)}</strong>
            <span>removed</span>
          </div>
          <div>
            <strong>{formatRate(table.updatesPerSecond)}</strong>
            <span>updates</span>
          </div>
        </div>
        <Bars values={table.history} />
        <div className="tick-muted">
          {table.updatesPerSecond > 0 &&
          table.addedPerSecond === 0 &&
          table.removedPerSecond === 0
            ? 'Rows are modified in place: no rows added or removed in the last 10s'
            : 'Rows added + removed, last 60s'}
        </div>
      </section>

      <section>
        <h6>Visible columns</h6>
        <p className="tick-muted">
          Value changes in the rows on screen, last 10s. Columns that never
          change may point at a stuck feed.
        </p>
        <table className="tick-columns">
          <tbody>
            {columns.map(c => (
              <tr key={c.column}>
                <th title={c.name}>{c.name}</th>
                <td className="tick-bar-cell" aria-hidden="true">
                  <span style={{ width: `${(c.rate / maxRate) * 100}%` }} />
                </td>
                <td>{formatRate(c.rate)}</td>
                <td className="tick-muted">{formatAgo(c.last, now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className="tick-actions">
        <button
          type="button"
          className="btn btn-outline-primary btn-sm"
          onClick={() => {
            // eslint-disable-next-line no-param-reassign
            tracker.frozen = !tracker.frozen;
            refresh();
          }}
        >
          {tracker.frozen ? 'Resume' : 'Pause'}
        </button>
        <button
          type="button"
          className="btn btn-outline-primary btn-sm"
          onClick={() => tracker.reset()}
        >
          Reset
        </button>
      </div>
    </div>
  );
}

export default TickInspectorPage;
