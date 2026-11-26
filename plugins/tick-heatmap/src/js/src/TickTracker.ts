/**
 * Tracks how the cells of a grid's viewport change over time, independent of any
 * rendering. Feed it viewport snapshots with `observe`, then ask for the heat of a
 * cell or the change rate of a column.
 */

export type HeatMode = 'cells' | 'rows';

export interface TickSettings {
  /** Whether the heatmap overlay is drawn. */
  enabled: boolean;
  /** How long a change stays visible, in milliseconds. */
  decayMs: number;
  /** Highlight changed cells, or whole rows. */
  mode: HeatMode;
  /** Color numeric changes by direction (up/down) instead of a single color. */
  upDown: boolean;
  /**
   * Columns that identify a row. When set (and in the viewport), changes follow
   * rows as they move; otherwise rows are identified by position.
   */
  keyColumns: string[];
}

export const DEFAULT_SETTINGS: TickSettings = {
  enabled: false,
  decayMs: 1500,
  mode: 'cells',
  upDown: true,
  keyColumns: [],
};

export interface ViewportCell {
  value: unknown;
}

export interface ViewportRowLike {
  data: Map<number | string, ViewportCell>;
}

export interface ViewportLike {
  offset: number;
  rows: ViewportRowLike[];
}

export type Direction = -1 | 0 | 1;

export interface CellHeat {
  heat: number;
  direction: Direction;
}

export interface ColumnRate {
  column: number;
  changesPerSecond: number;
  lastChange: number | null;
}

export interface TableRate {
  addedPerSecond: number;
  removedPerSecond: number;
  updatesPerSecond: number;
  size: number | null;
  /** Rows added + removed per second, for each of the last `historySeconds`. */
  history: number[];
}

interface Change {
  time: number;
  direction: Direction;
}

interface TableEvent {
  time: number;
  added: number;
  removed: number;
}

const RATE_WINDOW_MS = 10_000;
const HISTORY_SECONDS = 60;

/** A comparable key for a cell value. Handles JS API wrappers (longs, dates, ...). */
export function valueKey(value: unknown): string {
  if (value == null) {
    return '\u2205';
  }
  if (typeof value === 'object') {
    const v = value as { valueOf?: () => unknown };
    const primitive = typeof v.valueOf === 'function' ? v.valueOf() : value;
    return typeof primitive === 'object' ? String(value) : String(primitive);
  }
  return String(value);
}

/** The numeric value of a cell, if it has one. */
export function numericValue(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (value != null && typeof value === 'object') {
    // Dates (DateWrapper) also have asNumber, but up/down isn't meaningful for them.
    if (typeof (value as { asDate?: unknown }).asDate === 'function') {
      return null;
    }
    const { asNumber } = value as { asNumber?: () => number };
    if (typeof asNumber === 'function') {
      const n = asNumber.call(value);
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

export class TickTracker {
  settings: TickSettings;

  frozen = false;

  private previous = new Map<string, Map<number, string>>();

  private previousNumbers = new Map<string, Map<number, number>>();

  private previousOffset: number | null = null;

  private previousKeyed = false;

  private cellChanges = new Map<string, Map<number, Change>>();

  private rowChanges = new Map<string, number>();

  private columnEvents = new Map<number, number[]>();

  private columnLastChange = new Map<number, number>();

  private tableEvents: TableEvent[] = [];

  private tableSize: number | null = null;

  private tableSince: number | null = null;

  private listeners = new Set<() => void>();

  private settingsListeners = new Set<(settings: TickSettings) => void>();

  /** Set by the installer so settings changes can repaint the grid immediately. */
  requestRepaint: (() => void) | null = null;

  constructor(settings: Partial<TickSettings> = {}) {
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
  }

  setSettings(settings: Partial<TickSettings>): void {
    const keysChanged =
      settings.keyColumns != null &&
      settings.keyColumns.join('\u001f') !==
        this.settings.keyColumns.join('\u001f');
    this.settings = { ...this.settings, ...settings };
    if (keysChanged) {
      this.resetBaseline();
    }
    this.settingsListeners.forEach(listener => listener(this.settings));
    this.requestRepaint?.();
    this.notify();
  }

  /** Listen for settings changes only (not data changes). */
  subscribeSettings(listener: (settings: TickSettings) => void): () => void {
    this.settingsListeners.add(listener);
    return () => this.settingsListeners.delete(listener);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    this.listeners.forEach(listener => listener());
  }

  /** Forget what the viewport looked like, without forgetting recent changes. */
  resetBaseline(): void {
    this.previous.clear();
    this.previousNumbers.clear();
    this.previousOffset = null;
  }

  /** Forget everything. */
  reset(): void {
    this.resetBaseline();
    this.cellChanges.clear();
    this.rowChanges.clear();
    this.columnEvents.clear();
    this.columnLastChange.clear();
    this.tableEvents = [];
    this.tableSince = null;
    this.notify();
  }

  /**
   * The identity of a viewport row: its key column values when every key column is
   * present, otherwise its position.
   */
  static rowIdentity(
    viewport: ViewportLike,
    index: number,
    keyIndices: number[] | null
  ): string {
    const row = viewport.rows[index];
    if (keyIndices != null && keyIndices.length > 0 && row != null) {
      const parts: string[] = [];
      for (let k = 0; k < keyIndices.length; k += 1) {
        const cell = row.data.get(keyIndices[k]);
        if (cell === undefined) {
          return `p:${viewport.offset + index}`;
        }
        parts.push(valueKey(cell.value));
      }
      return `k:${parts.join('\u001f')}`;
    }
    return `p:${viewport.offset + index}`;
  }

  /**
   * Compare a viewport snapshot with the previous one and record what changed.
   *
   * @param viewport The current viewport data.
   * @param now The current time in milliseconds.
   * @param keyIndices Model indices of the key columns, or null for positional rows.
   * @returns The number of cells that changed.
   */
  observe(
    viewport: ViewportLike | null,
    now: number,
    keyIndices: number[] | null = null
  ): number {
    if (viewport == null) {
      return 0;
    }
    const keyed = keyIndices != null && keyIndices.length > 0;
    // Positional rows only line up with the previous snapshot if the viewport didn't scroll.
    const comparable =
      !this.frozen &&
      this.previous.size > 0 &&
      keyed === this.previousKeyed &&
      (keyed || viewport.offset === this.previousOffset);

    const current = new Map<string, Map<number, string>>();
    const currentNumbers = new Map<string, Map<number, number>>();
    let changes = 0;
    for (let r = 0; r < viewport.rows.length; r += 1) {
      const identity = TickTracker.rowIdentity(viewport, r, keyIndices);
      const values = new Map<number, string>();
      const numbers = new Map<number, number>();
      const before = comparable ? this.previous.get(identity) : undefined;
      const beforeNumbers = this.previousNumbers.get(identity);
      // eslint-disable-next-line no-restricted-syntax
      for (const [column, cell] of viewport.rows[r].data) {
        if (typeof column !== 'number') {
          // eslint-disable-next-line no-continue
          continue;
        }
        const key = valueKey(cell.value);
        values.set(column, key);
        const n = numericValue(cell.value);
        if (n != null) {
          numbers.set(column, n);
        }
        const old = before?.get(column);
        if (old === undefined || old === key) {
          // eslint-disable-next-line no-continue
          continue;
        }
        const oldNumber = beforeNumbers?.get(column);
        let direction: Direction = 0;
        if (n != null && oldNumber != null && n !== oldNumber) {
          direction = n > oldNumber ? 1 : -1;
        }
        this.recordChange(identity, column, direction, now);
        changes += 1;
      }
      current.set(identity, values);
      currentNumbers.set(identity, numbers);
    }
    this.previous = current;
    this.previousNumbers = currentNumbers;
    this.previousOffset = viewport.offset;
    this.previousKeyed = keyed;
    if (changes > 0) {
      this.notify();
    }
    return changes;
  }

  private recordChange(
    identity: string,
    column: number,
    direction: Direction,
    now: number
  ): void {
    let cells = this.cellChanges.get(identity);
    if (cells == null) {
      cells = new Map();
      this.cellChanges.set(identity, cells);
    }
    cells.set(column, { time: now, direction });
    this.rowChanges.set(identity, now);
    let events = this.columnEvents.get(column);
    if (events == null) {
      events = [];
      this.columnEvents.set(column, events);
    }
    events.push(now);
    while (events.length > 0 && events[0] < now - HISTORY_SECONDS * 1000) {
      events.shift();
    }
    this.columnLastChange.set(column, now);
  }

  private fade(time: number, now: number): number {
    const age = now - time;
    if (age < 0) {
      return 1;
    }
    return Math.max(0, 1 - age / Math.max(1, this.settings.decayMs));
  }

  /** The heat of a cell, from 0 (no recent change) to 1 (just changed). */
  cellHeat(identity: string, column: number, now: number): CellHeat | null {
    if (this.settings.mode === 'rows') {
      const time = this.rowChanges.get(identity);
      if (time == null) {
        return null;
      }
      const heat = this.fade(time, now);
      return heat > 0 ? { heat, direction: 0 } : null;
    }
    const change = this.cellChanges.get(identity)?.get(column);
    if (change == null) {
      return null;
    }
    const heat = this.fade(change.time, now);
    return heat > 0 ? { heat, direction: change.direction } : null;
  }

  /** Whether any cell is still fading. Also drops fully faded changes. */
  isActive(now: number): boolean {
    let active = false;
    this.cellChanges.forEach((cells, identity) => {
      cells.forEach((change, column) => {
        if (this.fade(change.time, now) > 0) {
          active = true;
        } else {
          cells.delete(column);
        }
      });
      if (cells.size === 0) {
        this.cellChanges.delete(identity);
      }
    });
    this.rowChanges.forEach((time, identity) => {
      if (this.fade(time, now) <= 0) {
        this.rowChanges.delete(identity);
      }
    });
    return active;
  }

  /**
   * Changes per second over the last `windowMs` (at most 60s) for each column that
   * has changed since the tracker was installed, busiest first.
   */
  columnRates(now: number, windowMs = RATE_WINDOW_MS): ColumnRate[] {
    const rates: ColumnRate[] = [];
    this.columnEvents.forEach((events, column) => {
      const count = events.filter(time => time >= now - windowMs).length;
      rates.push({
        column,
        changesPerSecond: (count * 1000) / windowMs,
        lastChange: this.columnLastChange.get(column) ?? null,
      });
    });
    return rates.sort(
      (a, b) =>
        b.changesPerSecond - a.changesPerSecond ||
        (b.lastChange ?? 0) - (a.lastChange ?? 0)
    );
  }

  /** Mark when table-level updates started being recorded, so early rates aren't diluted. */
  startTableActivity(now: number): void {
    this.tableSince = now;
  }

  /** Record a table-level update (from a subscription to the whole table). */
  recordTableUpdate(
    added: number,
    removed: number,
    size: number,
    now: number
  ): void {
    if (this.frozen) {
      return;
    }
    this.tableEvents.push({ time: now, added, removed });
    this.tableSize = size;
    const cutoff = now - HISTORY_SECONDS * 1000;
    while (this.tableEvents.length > 0 && this.tableEvents[0].time < cutoff) {
      this.tableEvents.shift();
    }
    this.notify();
  }

  tableRate(now: number, windowMs = RATE_WINDOW_MS): TableRate {
    const recent = this.tableEvents.filter(e => e.time >= now - windowMs);
    const observedMs =
      this.tableSince == null
        ? windowMs
        : Math.max(1000, now - this.tableSince);
    const seconds = Math.min(windowMs, observedMs) / 1000;
    const history = new Array<number>(HISTORY_SECONDS).fill(0);
    this.tableEvents.forEach(e => {
      const bucket = HISTORY_SECONDS - 1 - Math.floor((now - e.time) / 1000);
      if (bucket >= 0 && bucket < HISTORY_SECONDS) {
        history[bucket] += e.added + e.removed;
      }
    });
    return {
      addedPerSecond: recent.reduce((sum, e) => sum + e.added, 0) / seconds,
      removedPerSecond: recent.reduce((sum, e) => sum + e.removed, 0) / seconds,
      updatesPerSecond: recent.length / seconds,
      size: this.tableSize,
      history,
    };
  }
}

export default TickTracker;
