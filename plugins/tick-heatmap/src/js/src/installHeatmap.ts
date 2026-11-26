import {
  type IrisGridModel,
  IrisGridModel as IrisGridModelClass,
} from '@deephaven/iris-grid';
import { TickTracker, type ViewportLike } from './TickTracker';
import { heatFill, resolveColors, type HeatColors } from './colors';

const REPAINT_INTERVAL_MS = 80;
const TRACKER_PROPERTY = '__tickHeatmapTracker';

type BackgroundColorForCell = IrisGridModel['backgroundColorForCell'];

/** The tracker installed on a model, if any. */
export function getTracker(
  model: IrisGridModel | null | undefined
): TickTracker | null {
  const tracker = (model as unknown as Record<string, unknown> | null)?.[
    TRACKER_PROPERTY
  ];
  return tracker instanceof TickTracker ? tracker : null;
}

/** The model's viewport data, if it is a table-like model. */
export function viewportOf(model: IrisGridModel): ViewportLike | null {
  const viewport = (model as unknown as { viewportData?: unknown })
    .viewportData;
  if (
    viewport != null &&
    typeof viewport === 'object' &&
    Array.isArray((viewport as ViewportLike).rows) &&
    typeof (viewport as ViewportLike).offset === 'number'
  ) {
    return viewport as ViewportLike;
  }
  return null;
}

/** Model indices of the named columns, or null if any is missing. */
export function columnIndices(
  model: IrisGridModel,
  names: readonly string[]
): number[] | null {
  if (names.length === 0) {
    return null;
  }
  const indices = names.map(name =>
    model.columns.findIndex(column => column.name === name)
  );
  return indices.every(i => i >= 0) ? indices : null;
}

/**
 * Install the tick heatmap on a model: track viewport changes and tint changed
 * cells by overriding `backgroundColorForCell`.
 *
 * The override is defined on the model object itself. For an `IrisGridProxyModel`
 * that shadows the inner model's method without touching the inner model, and
 * keeps working when the proxy swaps its inner model (rollups, pivots, ...).
 *
 * @returns A function that removes the heatmap again.
 */
export function installHeatmap(
  model: IrisGridModel,
  tracker: TickTracker,
  colors: HeatColors = resolveColors()
): () => void {
  const target = model as unknown as Record<string, unknown>;
  // An override another middleware already defined on this model, so we chain to it.
  const previousBackground = Object.getOwnPropertyDescriptor(
    target,
    'backgroundColorForCell'
  );
  const fallbackBackground =
    model.backgroundColorForCell as BackgroundColorForCell;
  let keyIndices = columnIndices(model, tracker.settings.keyColumns);
  let repaintTimer: ReturnType<typeof setInterval> | null = null;
  let repainting = false;

  const repaint = (): void => {
    repainting = true;
    try {
      // A plain CustomEvent: @deephaven/utils (EventShimCustomEvent) isn't provided
      // to plugins by the host, and the model's event-target-shim accepts DOM events.
      (
        model as unknown as { dispatchEvent: (event: Event) => boolean }
      ).dispatchEvent(new CustomEvent(IrisGridModelClass.EVENT.UPDATED));
    } finally {
      repainting = false;
    }
  };

  const startRepaintLoop = (): void => {
    if (repaintTimer != null) {
      return;
    }
    repaintTimer = setInterval(() => {
      const active = tracker.isActive(Date.now());
      repaint();
      if (!active && repaintTimer != null) {
        clearInterval(repaintTimer);
        repaintTimer = null;
      }
    }, REPAINT_INTERVAL_MS);
  };

  const handleUpdated = (): void => {
    // Ignore the synthetic updates we dispatch to repaint.
    if (repainting) {
      return;
    }
    keyIndices = columnIndices(model, tracker.settings.keyColumns);
    const changes = tracker.observe(viewportOf(model), Date.now(), keyIndices);
    if (changes > 0 && tracker.settings.enabled) {
      startRepaintLoop();
    }
  };

  function backgroundColorForCell(
    this: IrisGridModel,
    x: number,
    y: number,
    theme: Parameters<BackgroundColorForCell>[2]
  ): string | null {
    const inner = (model as unknown as { model?: IrisGridModel }).model;
    let base = previousBackground?.value as BackgroundColorForCell | undefined;
    if (base == null) {
      base =
        inner != null && inner !== model
          ? inner.backgroundColorForCell
          : fallbackBackground;
    }
    const baseColor = base?.call(model, x, y, theme) ?? null;
    if (!tracker.settings.enabled) {
      return baseColor;
    }
    const viewport = viewportOf(model);
    const index = viewport == null ? -1 : y - viewport.offset;
    if (viewport == null || index < 0 || index >= viewport.rows.length) {
      return baseColor;
    }
    const identity = TickTracker.rowIdentity(viewport, index, keyIndices);
    const heat = tracker.cellHeat(identity, x, Date.now());
    return heat == null ? baseColor : heatFill(colors, heat, tracker.settings);
  }

  Object.defineProperty(target, 'backgroundColorForCell', {
    configurable: true,
    writable: true,
    value: backgroundColorForCell,
  });
  Object.defineProperty(target, TRACKER_PROPERTY, {
    configurable: true,
    writable: true,
    value: tracker,
  });
  model.addEventListener(IrisGridModelClass.EVENT.UPDATED, handleUpdated);
  tracker.resetBaseline();
  // eslint-disable-next-line no-param-reassign
  tracker.requestRepaint = () => {
    keyIndices = columnIndices(model, tracker.settings.keyColumns);
    repaint();
    if (tracker.settings.enabled && tracker.isActive(Date.now())) {
      startRepaintLoop();
    }
  };

  return () => {
    model.removeEventListener(IrisGridModelClass.EVENT.UPDATED, handleUpdated);
    if (repaintTimer != null) {
      clearInterval(repaintTimer);
      repaintTimer = null;
    }
    // eslint-disable-next-line no-param-reassign
    tracker.requestRepaint = null;
    if (previousBackground != null) {
      Object.defineProperty(
        target,
        'backgroundColorForCell',
        previousBackground
      );
    } else {
      delete target.backgroundColorForCell;
    }
    delete target[TRACKER_PROPERTY];
  };
}

export default installHeatmap;
