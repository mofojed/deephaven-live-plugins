import type { CellHeat, TickSettings } from './TickTracker';

export type Rgb = [number, number, number];

export interface HeatColors {
  change: Rgb;
  up: Rgb;
  down: Rgb;
}

export const FALLBACK_COLORS: HeatColors = {
  change: [255, 196, 0],
  up: [0, 200, 120],
  down: [240, 70, 90],
};

/** Parse `rgb(...)`, `rgba(...)` or `#rrggbb` into its channels. */
export function parseColor(color: string | null | undefined): Rgb | null {
  if (color == null) {
    return null;
  }
  const text = color.trim();
  const rgb = text.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (rgb != null) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  const hex = text.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})/i);
  if (hex != null) {
    return [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16)];
  }
  return null;
}

function resolveCssColor(variable: string, fallback: Rgb): Rgb {
  if (typeof document === 'undefined' || document.body == null) {
    return fallback;
  }
  // Theme variables may reference other variables, so let the browser resolve them.
  const probe = document.createElement('span');
  probe.style.color = `var(${variable})`;
  probe.style.display = 'none';
  document.body.appendChild(probe);
  const resolved = parseColor(getComputedStyle(probe).color);
  probe.remove();
  return resolved ?? fallback;
}

/** Resolve the heatmap colors from the current Deephaven theme. */
export function resolveColors(): HeatColors {
  return {
    change: resolveCssColor('--dh-color-visual-yellow', FALLBACK_COLORS.change),
    up: resolveCssColor('--dh-color-visual-green', FALLBACK_COLORS.up),
    down: resolveCssColor('--dh-color-visual-red', FALLBACK_COLORS.down),
  };
}

/** The translucent fill drawn over a cell for a given heat. */
export function heatFill(
  colors: HeatColors,
  { heat, direction }: CellHeat,
  settings: Pick<TickSettings, 'mode' | 'upDown'>
): string {
  let rgb = colors.change;
  if (settings.upDown && direction > 0) {
    rgb = colors.up;
  } else if (settings.upDown && direction < 0) {
    rgb = colors.down;
  }
  const alpha =
    settings.mode === 'rows' ? 0.06 + 0.24 * heat : 0.12 + 0.43 * heat;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(3)})`;
}
