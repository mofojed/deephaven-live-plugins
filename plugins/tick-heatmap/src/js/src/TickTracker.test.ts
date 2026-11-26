import {
  TickTracker,
  numericValue,
  valueKey,
  type ViewportLike,
} from './TickTracker';
import { heatFill, parseColor, FALLBACK_COLORS } from './colors';
import {
  makeTableOptionsTransform,
  HEATMAP_ITEM_TYPE,
} from './useTickHeatmapMiddleware';

jest.mock('./TickHeatmapPage', () => ({ TickHeatmapPage: () => null }));

function viewport(offset: number, rows: unknown[][]): ViewportLike {
  return {
    offset,
    rows: rows.map(values => ({
      data: new Map(values.map((value, column) => [column, { value }])),
    })),
  };
}

describe('valueKey and numericValue', () => {
  it('handles primitives and JS API wrappers', () => {
    const long = { valueOf: () => '42', asNumber: () => 42 };
    expect(valueKey(null)).toBe(valueKey(undefined));
    expect(valueKey(long)).toBe('42');
    expect(valueKey(1.5)).toBe('1.5');
    expect(numericValue(long)).toBe(42);
    expect(numericValue('x')).toBeNull();
    expect(numericValue(Number.NaN)).toBeNull();
    expect(
      numericValue({ asNumber: () => 1, asDate: () => new Date() })
    ).toBeNull();
  });
});

describe('TickTracker', () => {
  it('records changed cells with direction and fades them', () => {
    const tracker = new TickTracker({ decayMs: 1000 });
    expect(
      tracker.observe(
        viewport(0, [
          ['A', 1],
          ['B', 5],
        ]),
        0
      )
    ).toBe(0);
    expect(
      tracker.observe(
        viewport(0, [
          ['A', 2],
          ['B', 4],
        ]),
        100
      )
    ).toBe(2);

    expect(tracker.cellHeat('p:0', 1, 100)).toEqual({ heat: 1, direction: 1 });
    expect(tracker.cellHeat('p:1', 1, 600)).toEqual({
      heat: 0.5,
      direction: -1,
    });
    expect(tracker.cellHeat('p:0', 0, 100)).toBeNull();
    expect(tracker.isActive(600)).toBe(true);
    expect(tracker.cellHeat('p:0', 1, 1200)).toBeNull();
    expect(tracker.isActive(1200)).toBe(false);
  });

  it('re-baselines instead of flagging changes when a positional viewport scrolls', () => {
    const tracker = new TickTracker();
    tracker.observe(viewport(0, [['A'], ['B']]), 0);
    expect(tracker.observe(viewport(1, [['B'], ['C']]), 10)).toBe(0);
    expect(tracker.observe(viewport(1, [['B'], ['D']]), 20)).toBe(1);
  });

  it('follows rows by key columns as they move', () => {
    const tracker = new TickTracker();
    tracker.observe(
      viewport(0, [
        ['A', 1],
        ['B', 1],
      ]),
      0,
      [0]
    );
    // B moves to the top and A changes; positions differ but keys line up.
    expect(
      tracker.observe(
        viewport(0, [
          ['B', 1],
          ['A', 2],
        ]),
        10,
        [0]
      )
    ).toBe(1);
    expect(tracker.cellHeat('k:A', 1, 10)?.direction).toBe(1);
    expect(tracker.cellHeat('k:B', 1, 10)).toBeNull();
  });

  it('highlights whole rows in rows mode', () => {
    const tracker = new TickTracker({ mode: 'rows', decayMs: 1000 });
    tracker.observe(viewport(0, [['A', 1, 'x']]), 0);
    tracker.observe(viewport(0, [['A', 1, 'y']]), 0);
    expect(tracker.cellHeat('p:0', 0, 0)).toEqual({ heat: 1, direction: 0 });
  });

  it('does not record while frozen', () => {
    const tracker = new TickTracker();
    tracker.observe(viewport(0, [['A']]), 0);
    tracker.frozen = true;
    expect(tracker.observe(viewport(0, [['B']]), 10)).toBe(0);
    tracker.recordTableUpdate(5, 0, 10, 10);
    expect(tracker.tableRate(10).addedPerSecond).toBe(0);
  });

  it('computes column and table rates', () => {
    const tracker = new TickTracker();
    tracker.observe(viewport(0, [[1, 'a']]), 0);
    for (let t = 1; t <= 5; t += 1) {
      tracker.observe(viewport(0, [[1 + t, 'a']]), t * 1000);
      tracker.recordTableUpdate(2, 1, 100 + t, t * 1000);
    }
    // Querying a short window must not drop history needed by a longer one.
    expect(tracker.columnRates(5000, 1000)[0].changesPerSecond).toBe(2);
    expect(tracker.columnRates(5000, 30_000)[0].changesPerSecond).toBeCloseTo(
      5 / 30
    );
    const [busiest] = tracker.columnRates(5000);
    expect(busiest).toMatchObject({
      column: 0,
      changesPerSecond: 0.5,
      lastChange: 5000,
    });
    const table = tracker.tableRate(5000);
    expect(table).toMatchObject({
      addedPerSecond: 1,
      removedPerSecond: 0.5,
      size: 105,
    });
    expect(table.history[table.history.length - 1]).toBe(3);
  });

  it('measures early table rates over the time observed so far', () => {
    const tracker = new TickTracker();
    tracker.startTableActivity(0);
    tracker.recordTableUpdate(20, 0, 20, 1000);
    tracker.recordTableUpdate(20, 0, 40, 2000);
    expect(tracker.tableRate(2000).addedPerSecond).toBe(20);
  });

  it('notifies settings listeners and resets the baseline when keys change', () => {
    const tracker = new TickTracker();
    const listener = jest.fn();
    const repaint = jest.fn();
    tracker.subscribeSettings(listener);
    tracker.requestRepaint = repaint;
    tracker.observe(viewport(0, [['A']]), 0);
    tracker.setSettings({ keyColumns: ['Sym'] });
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ keyColumns: ['Sym'] })
    );
    expect(repaint).toHaveBeenCalled();
    // Baseline was reset, so the next snapshot is not compared.
    expect(tracker.observe(viewport(0, [['B']]), 10)).toBe(0);
  });
});

describe('colors', () => {
  it('parses css colors', () => {
    expect(parseColor('rgb(1, 2, 3)')).toEqual([1, 2, 3]);
    expect(parseColor('rgba(1 2 3 / 50%)')).toEqual([1, 2, 3]);
    expect(parseColor('#0a0b0c')).toEqual([10, 11, 12]);
    expect(parseColor('hsl(1, 2%, 3%)')).toBeNull();
  });

  it('colors by direction only when enabled', () => {
    const settings = { mode: 'cells' as const, upDown: true };
    expect(heatFill(FALLBACK_COLORS, { heat: 1, direction: 1 }, settings)).toBe(
      'rgba(0, 200, 120, 0.550)'
    );
    expect(
      heatFill(
        FALLBACK_COLORS,
        { heat: 0, direction: -1 },
        { ...settings, upDown: false }
      )
    ).toBe('rgba(255, 196, 0, 0.120)');
  });
});

describe('makeTableOptionsTransform', () => {
  it('composes with upstream items and adds one page item', () => {
    const upstream = jest.fn(items => items.slice(1));
    const result = makeTableOptionsTransform(
      upstream,
      false
    )([
      { type: 'plugin:x:a', title: 'A' },
      { type: 'plugin:x:b', title: 'B' },
    ]);
    expect(result.map(item => item.type)).toEqual([
      'plugin:x:b',
      HEATMAP_ITEM_TYPE,
    ]);
    // A page item, not a menu switch, and no subtitle while off.
    expect(result[1]).toMatchObject({ title: 'Tick Heatmap' });
    expect(result[1].isOn).toBeUndefined();
    expect(result[1].subtitle).toBeUndefined();
    expect(result[1].configPage).toBeDefined();
  });

  it('shows that the heatmap is on', () => {
    const [item] = makeTableOptionsTransform(undefined, true)([]);
    expect(item.subtitle).toBe('On');
  });
});
