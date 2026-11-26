import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { vsFlame } from '@deephaven/icons';
import type {
  IrisGridModel,
  IrisGridModelTransform,
  OptionItem,
  PluginOptionKey,
  TableOptionsTransform,
} from '@deephaven/iris-grid';
import { installHeatmap } from './installHeatmap';
import { TickTracker, type TickSettings } from './TickTracker';
import { TickHeatmapPage } from './TickHeatmapPage';

export const HEATMAP_ITEM_TYPE: PluginOptionKey = 'plugin:tick-heatmap:page';

export interface TickHeatmapMiddlewareParams {
  transformModel: IrisGridModelTransform | undefined;
  transformTableOptions: TableOptionsTransform | undefined;
  initialSettings?: Partial<TickSettings> | null;
  onSettingsChange?: (settings: TickSettings) => void;
}

export interface TickHeatmapMiddleware {
  transformModel: IrisGridModelTransform;
  transformTableOptions: TableOptionsTransform;
}

/**
 * Build the Table Options transform that adds the Tick Heatmap item. The item opens
 * a page with the on/off switch and settings, and shows "On" while enabled.
 */
export function makeTableOptionsTransform(
  upstream: TableOptionsTransform | undefined,
  enabled: boolean
): TableOptionsTransform {
  return defaults => {
    const base = upstream != null ? upstream(defaults) : defaults;
    const item: OptionItem = {
      type: HEATMAP_ITEM_TYPE,
      title: 'Tick Heatmap',
      subtitle: enabled ? 'On' : undefined,
      icon: vsFlame,
      order: 1050,
      configPage: TickHeatmapPage,
    };
    return [...base, item];
  };
}

/**
 * Shared body of the widget and panel middlewares. Owns one tracker per grid,
 * installs it on every model the host builds, and contributes the Table Options
 * items. The model transform is referentially stable so it never forces a rebuild.
 */
export function useTickHeatmapMiddleware({
  transformModel: upstreamTransformModel,
  transformTableOptions: upstreamTableOptions,
  initialSettings,
  onSettingsChange,
}: TickHeatmapMiddlewareParams): TickHeatmapMiddleware {
  const trackerRef = useRef<TickTracker | null>(null);
  if (trackerRef.current == null) {
    trackerRef.current = new TickTracker(initialSettings ?? {});
  }
  const tracker = trackerRef.current;
  const uninstallRef = useRef<(() => void) | null>(null);
  const [enabled, setEnabled] = useState(tracker.settings.enabled);

  useEffect(
    () =>
      tracker.subscribeSettings(settings => {
        setEnabled(settings.enabled);
        onSettingsChange?.(settings);
      }),
    [tracker, onSettingsChange]
  );

  useEffect(
    () => () => {
      uninstallRef.current?.();
      uninstallRef.current = null;
    },
    []
  );

  const transformModel = useCallback<IrisGridModelTransform>(
    async (model: IrisGridModel) => {
      const transformed =
        upstreamTransformModel != null
          ? await upstreamTransformModel(model)
          : model;
      uninstallRef.current?.();
      uninstallRef.current = installHeatmap(transformed, tracker);
      return transformed;
    },
    [upstreamTransformModel, tracker]
  );

  const transformTableOptions = useMemo(
    () => makeTableOptionsTransform(upstreamTableOptions, enabled),
    [upstreamTableOptions, enabled]
  );

  return { transformModel, transformTableOptions };
}

export default useTickHeatmapMiddleware;
