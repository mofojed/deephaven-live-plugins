import { QueryGraphPlugin } from './QueryGraphPlugin';
import styles from './QueryGraph.css?inline';

// Inject the styles once when the bundle loads so the plugin ships as a single JS file.
const styleElement = document.createElement('style');
styleElement.textContent = styles;
document.head.appendChild(styleElement);

export { QueryGraphPlugin } from './QueryGraphPlugin';
export { QueryGraphView } from './QueryGraphView';
export { computeLayout } from './layout';
export type * from './QueryGraphTypes';

export default QueryGraphPlugin;
