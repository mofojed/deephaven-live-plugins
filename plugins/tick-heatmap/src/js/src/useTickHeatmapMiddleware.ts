import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { vsFlame, vsPulse } from '@deephaven/icons';
import type {
  IrisGridModel,
  IrisGridModelTransform,
  OptionItem,
  PluginOptionKey,
  TableOptionsTransform,
} from '@deephaven/iris-grid';
import { installHeatmap } from './installHeatmap';
import { TickTracker, type TickSettings } from './TickTracker';
import { TickInspectorPage } from './TickInspectorPage';

export const TOGGLE_ITEM_TYPE: PluginOptionKey = 'plugin:tick-heatmap:toggle';
export const INSPECTOR_ITEM_TYPE: PluginOptionKey =
  'plugin:tick-heatmap:inspector';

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

/** Build the Table Options items for the heatmap toggle and the inspector page. */
export function makeTableOptionsTransform(
  upstream: TableOptionsTransform | undefined,
  enabled: boolean,
  toggle: () => void
): TableOptionsTransform {
  return defaults => {
    const base = upstream != null ? upstream(defaults) : defaults;
    const items: OptionItem[] = [
      {
        type: TOGGLE_ITEM_TYPE,
        title: 'Tick Heatmap',
        icon: vsFlame,
        isOn: enabled,
        onChange: toggle,
        order: 1050,
      },
      {
        type: INSPECTOR_ITEM_TYPE,
        title: 'Tick Inspector',
        subtitle: 'Update rates and heatmap settings',
        icon: vsPulse,
        order: 1060,
        configPage: TickInspectorPage,
      },
    ];
    return [...base, ...items];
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
    () =>
      makeTableOptionsTransform(upstreamTableOptions, enabled, () =>
        tracker.setSettings({ enabled: !tracker.settings.enabled })
      ),
    [upstreamTableOptions, enabled, tracker]
  );

  return { transformModel, transformTableOptions };
}

export default useTickHeatmapMiddleware;
