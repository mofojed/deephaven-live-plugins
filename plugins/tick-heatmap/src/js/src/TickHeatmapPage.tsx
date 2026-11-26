import React, { useEffect, useId, useMemo, useReducer, useState } from 'react';
import {
  Button,
  Checkbox,
  Radio,
  RadioGroup,
  SearchInput,
  Slider,
  UISwitch,
} from '@deephaven/components';
import type { IrisGridTableOptionsPageProps } from '@deephaven/iris-grid';
import type { dh as DhType } from '@deephaven/jsapi-types';
import Log from '@deephaven/log';
import { getTracker, viewportOf } from './installHeatmap';
import { type HeatMode, type TickTracker } from './TickTracker';

const log = Log.module('@deephaven/js-plugin-tick-heatmap.TickHeatmapPage');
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

/** The Tick Heatmap Table Options page: an on/off switch, then settings and activity. */
export function TickHeatmapPage({
  model,
}: IrisGridTableOptionsPageProps): JSX.Element {
  const tracker = getTracker(model);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const [keyFilter, setKeyFilter] = useState('');
  const switchId = useId();
  const enabled = tracker?.settings.enabled ?? false;
  // Only subscribe to whole-table activity while the heatmap is on.
  useTableActivity(model, enabled ? tracker : null);

  useEffect(() => {
    const unsubscribe = tracker?.subscribeSettings(refresh);
    if (!enabled) {
      return unsubscribe;
    }
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      clearInterval(timer);
      unsubscribe?.();
    };
  }, [tracker, enabled]);

  const columnNames = useMemo(() => model.columns.map(c => c.name), [model]);

  if (tracker == null) {
    return (
      <div className="tick-heatmap-page">
        <p className="text-muted">
          The tick heatmap is not available for this table.
        </p>
      </div>
    );
  }

  const { settings } = tracker;
  const enableSwitch = (
    <div className="tick-enable">
      <label htmlFor={switchId}>Highlight changes</label>
      <UISwitch
        id={switchId}
        on={settings.enabled}
        onClick={() => tracker.setSettings({ enabled: !settings.enabled })}
      />
    </div>
  );

  if (!settings.enabled) {
    return (
      <div className="tick-heatmap-page">
        {enableSwitch}
        <p className="text-muted">
          Tint cells as their values change, then fade them out. Turn it on to
          choose how changes are highlighted and to see how fast the table and
          each column are updating.
        </p>
      </div>
    );
  }

  const now = Date.now();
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
    <div className="tick-heatmap-page">
      {enableSwitch}

      <div className="section-title">Highlight</div>
      <div className="form-group">
        <RadioGroup
          aria-label="Highlight"
          value={settings.mode}
          onChange={value => tracker.setSettings({ mode: value as HeatMode })}
        >
          <Radio value="cells">Changed cells</Radio>
          <Radio value="rows">Whole rows</Radio>
        </RadioGroup>
      </div>
      <div className="form-group">
        <Checkbox
          checked={settings.upDown}
          onChange={e => tracker.setSettings({ upDown: e.target.checked })}
        >
          Green up / red down for numbers
        </Checkbox>
      </div>
      <div className="form-group">
        <Slider
          label="Fade after"
          minValue={0.25}
          maxValue={10}
          step={0.25}
          value={settings.decayMs / 1000}
          onChange={value => tracker.setSettings({ decayMs: value * 1000 })}
          formatOptions={{ style: 'unit', unit: 'second' }}
          width="100%"
        />
      </div>

      <div className="section-title">Row identity</div>
      <p className="text-muted">
        {settings.keyColumns.length > 0
          ? `Rows are identified by ${settings.keyColumns.join(
              ', '
            )}, so highlights follow them as they move.`
          : 'Rows are identified by position. Pick key columns so highlights follow rows as they move.'}
      </p>
      <SearchInput
        className="w-100"
        value={keyFilter}
        placeholder="Find column..."
        matchCount={keyFilter !== '' ? filteredKeys.length : undefined}
        onChange={e => setKeyFilter(e.target.value)}
      />
      <div className="tick-key-list">
        {filteredKeys.map(name => (
          <Checkbox
            key={name}
            checked={settings.keyColumns.includes(name)}
            onChange={() => toggleKey(name)}
          >
            {name}
          </Checkbox>
        ))}
      </div>

      <div className="section-title">Table activity</div>
      <div className="tick-stats">
        <div>
          <strong>{table.size ?? '–'}</strong>
          <span className="text-muted">rows</span>
        </div>
        <div>
          <strong>{formatRate(table.addedPerSecond)}</strong>
          <span className="text-muted">added</span>
        </div>
        <div>
          <strong>{formatRate(table.removedPerSecond)}</strong>
          <span className="text-muted">removed</span>
        </div>
        <div>
          <strong>{formatRate(table.updatesPerSecond)}</strong>
          <span className="text-muted">updates</span>
        </div>
      </div>
      <Bars values={table.history} />
      <p className="text-muted">
        {table.updatesPerSecond > 0 &&
        table.addedPerSecond === 0 &&
        table.removedPerSecond === 0
          ? 'Rows are modified in place: no rows added or removed in the last 10s.'
          : 'Rows added and removed, last 60s.'}
      </p>

      <div className="section-title">Visible columns</div>
      <p className="text-muted">
        Value changes in the rows on screen, last 10s. A column that stops
        changing may point at a stuck feed.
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
              <td className="text-muted">{formatAgo(c.last, now)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="section-footer">
        <Button
          kind="tertiary"
          onClick={() => {
            // eslint-disable-next-line no-param-reassign
            tracker.frozen = !tracker.frozen;
            refresh();
          }}
        >
          {tracker.frozen ? 'Resume' : 'Pause'}
        </Button>
        <Button kind="tertiary" onClick={() => tracker.reset()}>
          Reset
        </Button>
      </div>
    </div>
  );
}

export default TickHeatmapPage;
