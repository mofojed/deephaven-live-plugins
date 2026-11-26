import { useCallback } from 'react';
import type {
  IrisGridModelWidgetProps,
  IrisGridTableOptionsWidgetProps,
} from '@deephaven/iris-grid';
import { usePersistentState } from '@deephaven/dashboard';
import type { dh as DhType } from '@deephaven/jsapi-types';
import {
  createPanelMiddleware,
  createWidgetMiddleware,
  type WidgetComponentProps,
  type WidgetPanelProps,
} from '@deephaven/plugin';
import type { TickSettings } from './TickTracker';
import { useTickHeatmapMiddleware } from './useTickHeatmapMiddleware';

type ChainedWidgetProps = WidgetComponentProps<DhType.Table> &
  IrisGridTableOptionsWidgetProps &
  IrisGridModelWidgetProps;

type ChainedPanelProps = WidgetPanelProps<DhType.Table> &
  IrisGridTableOptionsWidgetProps &
  IrisGridModelWidgetProps;

/** Widget path (e.g. `GridWidgetPlugin`). Settings are not persisted. */
export const TickHeatmapMiddleware = createWidgetMiddleware<
  DhType.Table,
  ChainedWidgetProps
>(
  ({ transformModel, transformTableOptions }) => ({
    inject: {
      ...useTickHeatmapMiddleware({ transformModel, transformTableOptions }),
    },
  }),
  'TickHeatmapMiddleware'
);

/** Panel path (e.g. `IrisGridPanel`). Settings persist with the panel. */
export const TickHeatmapPanelMiddleware = createPanelMiddleware<
  DhType.Table,
  ChainedPanelProps
>(({ transformModel, transformTableOptions }) => {
  const [persisted, setPersisted] = usePersistentState<TickSettings | null>(
    null,
    { type: 'TickHeatmapPanel', version: 1 }
  );
  const handleSettingsChange = useCallback(
    (settings: TickSettings) => setPersisted({ ...settings }),
    [setPersisted]
  );
  return {
    inject: {
      ...useTickHeatmapMiddleware({
        transformModel,
        transformTableOptions,
        initialSettings: persisted,
        onSettingsChange: handleSettingsChange,
      }),
    },
  };
}, 'TickHeatmapPanelMiddleware');
