import { computeLayout, structureKey } from './layout';
import {
  formatCount,
  formatNanos,
  formatPercent,
  heat,
  sparklinePoints,
} from './format';
import { searchNodes } from './search';
import type { GraphNode } from './QueryGraphTypes';

describe('computeLayout', () => {
  it('assigns columns by longest path from a source', () => {
    // 1 -> 2 -> 4, 1 -> 3 -> 4, 1 -> 4 (shortcut must not pull 4 left)
    const layout = computeLayout(
      ['1', '2', '3', '4'],
      [
        { source: '1', target: '2' },
        { source: '1', target: '3' },
        { source: '2', target: '4' },
        { source: '3', target: '4' },
        { source: '1', target: '4' },
      ]
    );
    expect(layout.layers).toEqual([['1'], ['2', '3'], ['4']]);
    const x = (id: string) => layout.positions.get(id)?.x;
    expect(x('1')).toBeLessThan(x('2') ?? 0);
    expect(x('2')).toEqual(x('3'));
    expect(x('4')).toBeGreaterThan(x('3') ?? 0);
  });

  it('orders a column by its parents to avoid crossings', () => {
    // Sources 1 and 2 feed 4 and 3 respectively; 3 should sit beside 2.
    const layout = computeLayout(
      ['1', '2', '3', '4'],
      [
        { source: '1', target: '4' },
        { source: '2', target: '3' },
      ]
    );
    expect(layout.layers[1]).toEqual(['4', '3']);
  });

  it('ignores dangling and self edges and survives cycles', () => {
    const layout = computeLayout(
      ['a', 'b', 'c'],
      [
        { source: 'a', target: 'missing' },
        { source: 'a', target: 'a' },
        { source: 'b', target: 'c' },
        { source: 'c', target: 'b' },
      ]
    );
    expect(layout.positions.size).toBe(3);
    expect(layout.width).toBeGreaterThan(0);
  });

  it('handles an empty graph', () => {
    expect(computeLayout([], [])).toMatchObject({
      layers: [],
      width: 0,
      height: 0,
    });
  });

  it('builds a structure key independent of order', () => {
    expect(structureKey(['b', 'a'], [{ source: 'a', target: 'b' }])).toBe(
      structureKey(['a', 'b'], [{ source: 'a', target: 'b' }])
    );
  });
});

describe('format', () => {
  it('formats counts, percents and durations', () => {
    expect(formatCount(999)).toBe('999');
    expect(formatCount(1234)).toBe('1.2k');
    expect(formatCount(2_500_000)).toBe('2.5M');
    expect(formatCount(null)).toBe('–');
    expect(formatPercent(0)).toBe('0%');
    expect(formatPercent(0.0005)).toBe('<0.1%');
    expect(formatPercent(0.0123)).toBe('1.2%');
    expect(formatPercent(0.25)).toBe('25%');
    expect(formatNanos(1_500_000)).toBe('1.5 ms');
    expect(formatNanos(2_000)).toBe('2 µs');
  });

  it('computes heat relative to the busiest node with a floor', () => {
    expect(heat(0.1, 0.2)).toBe(0.5);
    expect(heat(0.001, 0.001)).toBe(0.05);
    expect(heat(0, 0.2)).toBe(0);
  });
});

describe('sparklinePoints', () => {
  it('scales values to the box', () => {
    expect(sparklinePoints([0, 1], 10, 12)).toEqual([
      [0, 11],
      [10, 1],
    ]);
    expect(sparklinePoints([], 10, 10)).toEqual([]);
  });
});

describe('searchNodes', () => {
  const node = (id: string, label: string, names: string[] = []) =>
    ({
      id,
      label,
      subtitle: '',
      description: '',
      names,
    }) as unknown as GraphNode;

  it('matches labels and names case-insensitively', () => {
    const nodes = [node('1', 'where'), node('2', 'aggBy', ['Totals'])];
    expect(searchNodes(nodes, '  ')).toBeNull();
    expect(searchNodes(nodes, 'WHERE')).toEqual(new Set(['1']));
    expect(searchNodes(nodes, 'totals')).toEqual(new Set(['2']));
  });
});
