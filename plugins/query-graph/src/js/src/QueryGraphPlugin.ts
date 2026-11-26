import { type WidgetPlugin, PluginType } from '@deephaven/plugin';
import type { dh } from '@deephaven/jsapi-types';
import { vsTypeHierarchySub } from '@deephaven/icons';
import { QueryGraphView } from './QueryGraphView';

export const QueryGraphPlugin: WidgetPlugin<dh.Widget> = {
  name: '@deephaven/js-plugin-query-graph',
  title: 'Query Graph',
  type: PluginType.WIDGET_PLUGIN,
  supportedTypes: 'deephaven.query_graph.QueryGraph',
  component: QueryGraphView,
  icon: vsTypeHierarchySub,
};

export default QueryGraphPlugin;
