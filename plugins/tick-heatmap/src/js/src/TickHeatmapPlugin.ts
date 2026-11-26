import { PluginType, type WidgetMiddlewarePlugin } from '@deephaven/plugin';
import type { dh as DhType } from '@deephaven/jsapi-types';
import {
  TickHeatmapMiddleware,
  TickHeatmapPanelMiddleware,
} from './TickHeatmapMiddleware';

/**
 * Adds a Tick Heatmap page to the Table Options of every grid, without the table
 * opting in.
 */
export const TickHeatmapPlugin: WidgetMiddlewarePlugin<DhType.Table> = {
  name: '@deephaven/js-plugin-tick-heatmap',
  type: PluginType.MIDDLEWARE_PLUGIN,
  supportedTypes: ['Table'],
  component: TickHeatmapMiddleware,
  panelComponent: TickHeatmapPanelMiddleware,
};

export default TickHeatmapPlugin;
