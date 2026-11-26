import { IrisGridModel } from '@deephaven/iris-grid';
import { getTracker, installHeatmap } from './installHeatmap';
import { TickTracker } from './TickTracker';
import { FALLBACK_COLORS } from './colors';

/** A minimal stand-in for an IrisGridProxyModel wrapping a table model. */
function makeModel() {
  const listeners = new Map<string, Set<(e: Event) => void>>();
  const inner = {
    viewportData: {
      offset: 0,
      rows: [] as { data: Map<number, { value: unknown }> }[],
    },
    backgroundColorForCell: jest.fn(() => 'base'),
  };
  const model = {
    model: inner,
    columns: [{ name: 'Sym' }, { name: 'Price' }],
    get viewportData() {
      return inner.viewportData;
    },
    backgroundColorForCell(...args: unknown[]) {
      return inner.backgroundColorForCell(...(args as []));
    },
    addEventListener: (type: string, fn: (e: Event) => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)?.add(fn);
    },
    removeEventListener: (type: string, fn: (e: Event) => void) => {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent: (event: Event) => {
      listeners.get(event.type)?.forEach(fn => fn(event));
      return true;
    },
    listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
  };
  const tick = (rows: unknown[][]) => {
    inner.viewportData = {
      offset: 0,
      rows: rows.map(values => ({
        data: new Map(values.map((value, column) => [column, { value }])),
      })),
    };
    model.dispatchEvent(new CustomEvent(IrisGridModel.EVENT.UPDATED));
  };
  return { model, inner, tick };
}

describe('installHeatmap', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('tints changed cells only while enabled, and uninstalls cleanly', () => {
    const { model, inner, tick } = makeModel();
    const tracker = new TickTracker({ enabled: true, decayMs: 1000 });
    const uninstall = installHeatmap(
      model as unknown as IrisGridModel,
      tracker,
      FALLBACK_COLORS
    );
    const theme = {} as never;

    expect(getTracker(model as unknown as IrisGridModel)).toBe(tracker);
    tick([['A', 1]]);
    tick([['A', 2]]);
    expect(model.backgroundColorForCell(1, 0, theme)).toMatch(
      /^rgba\(0, 200, 120/
    );
    expect(model.backgroundColorForCell(0, 0, theme)).toBe('base');

    tracker.setSettings({ enabled: false });
    expect(model.backgroundColorForCell(1, 0, theme)).toBe('base');

    uninstall();
    expect(getTracker(model as unknown as IrisGridModel)).toBeNull();
    expect(model.listenerCount(IrisGridModel.EVENT.UPDATED)).toBe(0);
    expect(
      Object.prototype.hasOwnProperty.call(model, '__tickHeatmapTracker')
    ).toBe(false);
    expect(inner.backgroundColorForCell).toHaveBeenCalled();
  });

  it('chains to an override another middleware installed, and restores it', () => {
    const { model, tick } = makeModel();
    const earlier = jest.fn(() => 'earlier');
    Object.defineProperty(model, 'backgroundColorForCell', {
      configurable: true,
      writable: true,
      value: earlier,
    });
    const tracker = new TickTracker({ enabled: true, decayMs: 1000 });
    const uninstall = installHeatmap(
      model as unknown as IrisGridModel,
      tracker,
      FALLBACK_COLORS
    );
    tick([['A', 1]]);
    tick([['A', 2]]);

    expect(model.backgroundColorForCell(0, 0, {} as never)).toBe('earlier');
    expect(model.backgroundColorForCell(1, 0, {} as never)).toMatch(/^rgba/);
    uninstall();
    expect(model.backgroundColorForCell).toBe(earlier);
  });

  it('repaints while changes fade, then stops', () => {
    const { model, tick } = makeModel();
    const tracker = new TickTracker({ enabled: true, decayMs: 200 });
    const repaints = jest.fn();
    const uninstall = installHeatmap(
      model as unknown as IrisGridModel,
      tracker,
      FALLBACK_COLORS
    );
    tick([['A', 1]]);
    tick([['A', 2]]);
    model.addEventListener(IrisGridModel.EVENT.UPDATED, repaints);
    jest.advanceTimersByTime(1000);
    const count = repaints.mock.calls.length;
    expect(count).toBeGreaterThan(0);
    jest.advanceTimersByTime(1000);
    expect(repaints.mock.calls.length).toBe(count);
    uninstall();
  });
});
