const SI = [
  { value: 1e12, suffix: 'T' },
  { value: 1e9, suffix: 'B' },
  { value: 1e6, suffix: 'M' },
  { value: 1e3, suffix: 'k' },
];

/** Format a count compactly, e.g. 1234 -> "1.2k". */
export function formatCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) {
    return '–';
  }
  const abs = Math.abs(value);
  const unit = SI.find(u => abs >= u.value);
  if (unit == null) {
    return Number.isInteger(value) ? `${value}` : value.toFixed(1);
  }
  const scaled = value / unit.value;
  return `${scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1)}${
    unit.suffix
  }`;
}

/** Format a fraction as a percentage, e.g. 0.0123 -> "1.2%". */
export function formatPercent(fraction: number): string {
  if (!Number.isFinite(fraction) || fraction <= 0) {
    return '0%';
  }
  const percent = fraction * 100;
  if (percent < 0.1) {
    return '<0.1%';
  }
  return `${percent >= 10 ? percent.toFixed(0) : percent.toFixed(1)}%`;
}

/** Format a duration in nanoseconds, e.g. 1_500_000 -> "1.5 ms". */
export function formatNanos(nanos: number): string {
  if (!Number.isFinite(nanos) || nanos <= 0) {
    return '0';
  }
  if (nanos >= 1e9) {
    return `${(nanos / 1e9).toFixed(2)} s`;
  }
  if (nanos >= 1e6) {
    return `${(nanos / 1e6).toFixed(1)} ms`;
  }
  if (nanos >= 1e3) {
    return `${(nanos / 1e3).toFixed(0)} µs`;
  }
  return `${nanos.toFixed(0)} ns`;
}

/**
 * Heat of a node relative to the busiest node, from 0 (cool) to 1 (hottest).
 * The busiest node is never cooler than `floor`, so a mostly-idle graph doesn't
 * paint its one busy node bright red.
 */
export function heat(usage: number, maxUsage: number, floor = 0.02): number {
  if (!Number.isFinite(usage) || usage <= 0) {
    return 0;
  }
  return Math.min(1, usage / Math.max(maxUsage, floor));
}

/** A color for a heat value: green -> yellow -> red. */
export function heatColor(value: number): string {
  const hue = Math.round(120 * (1 - Math.min(1, Math.max(0, value))));
  return `hsl(${hue}, 70%, 50%)`;
}

/** Build the SVG path points for a sparkline. */
export function sparklinePoints(
  values: number[],
  width: number,
  height: number
): Array<[number, number]> {
  if (values.length === 0) {
    return [];
  }
  const max = Math.max(...values, Number.EPSILON);
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  return values.map((v, i) => [
    values.length > 1 ? i * step : width,
    height - (Math.max(0, v) / max) * (height - 2) - 1,
  ]);
}
