import { TickHeatmapPlugin } from './TickHeatmapPlugin';
import styles from './TickHeatmap.css?inline';

// Inject the styles once when the bundle loads so the plugin ships as a single JS file.
const styleElement = document.createElement('style');
styleElement.textContent = styles;
document.head.appendChild(styleElement);

export { TickHeatmapPlugin } from './TickHeatmapPlugin';
export {
  TickHeatmapMiddleware,
  TickHeatmapPanelMiddleware,
} from './TickHeatmapMiddleware';
export { TickTracker, DEFAULT_SETTINGS } from './TickTracker';
export type { TickSettings, HeatMode } from './TickTracker';
export { installHeatmap, getTracker } from './installHeatmap';

export default TickHeatmapPlugin;
