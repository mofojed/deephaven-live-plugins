# Deephaven Plugin Tick Heatmap

See how your data is ticking, not just what it is. This middleware plugin adds a **Tick Heatmap** item to the **Table Options** menu of every grid, with no changes to your queries.

Open it and turn on **Highlight changes** to tint cells as they change and fade them out. Numbers that tick up flash green and numbers that tick down flash red. Other changes flash yellow. While the heatmap is on, the menu item shows **On**, and the page shows:

- **Highlight:** changed cells or whole rows, up/down coloring, and how long a change stays visible (0.25–10s).
- **Row identity:** by default rows are identified by position. Pick key columns (for example `Sym`) so highlights follow rows as they move, re-sort or insert above.
- **Table activity:** table size, rows added and removed per second, and updates per second for the whole table, with a 60-second history. This comes from a lightweight subscription to the table's row set only (no column data), opened only while the page is shown.
- **Visible columns:** how often each on-screen column changes, and when it last changed. A column that stops changing points at a stuck feed, and a hot column stands out immediately.
- **Pause** and **Reset**.

![Tick heatmap page](https://raw.githubusercontent.com/mofojed/deephaven-live-plugins/main/plugins/tick-heatmap/docs/tick-heatmap.png)

Settings are saved with the panel, so a dashboard reloads with the heatmap still on.

## Installation

```sh
pip install deephaven-plugin-tick-heatmap
```

Restart the server after installing. The package only serves the JS plugin to the web UI, so there is nothing to import in Python.

## Where it works

The heatmap works on table panels opened from the console or the **Panels** menu, and on table widgets embedded with `/iframe/widget`. It does not attach to `deephaven.ui` `ui.table` components, which render their own grid.

## Examples

The plugin has no Python API. Create any ticking table, open it, then use **Table Options (☰) → Tick Heatmap** and turn on **Highlight changes**. These tables each show a different part of the plugin.

### Prices that tick up and down

`last_by` updates each row in place, so changed cells flash green when a price rises and red when it falls. `Size` is an integer, so it gets the same treatment. `Venue` isn't a number, so its changes flash yellow.

```python
from deephaven import time_table

quotes = (
    time_table("PT0.2S")
    .update(
        [
            "Sym = `S` + (i % 8)",
            "Bid = 100 + Math.round(Math.random() * 500) / 100.0",
            "Ask = Bid + 0.05",
            "Size = (int)(Math.random() * 1000)",
            "Venue = Math.random() < 0.5 ? `NYSE` : `ARCA`",
        ]
    )
    .last_by("Sym")
)
```

Try **Whole rows** on the Tick Heatmap page to highlight the entire row on any change, and the fade slider to make flashes linger (up to 10s) on a slower table.

### Rows that move around

Sorting by price makes rows jump up and down the grid. Rows are identified by position by default, so a moved row shows as changed cells. Under **Row identity**, check `Sym`: highlights now follow each symbol, and only real value changes flash.

```python
leaderboard = quotes.sort_descending("Bid")
```

### Spotting a stuck feed

The **Visible columns** section shows how often each on-screen column changes and when it last did. Here `Venue1` ticks steadily, while `Venue2` alternates between 30 seconds of ticking and 30 seconds of silence. About 10 seconds into each quiet spell, `Venue2` drops to `0/s` and its "last change" time keeps growing, until it recovers.

```python
venues = (
    time_table("PT0.2S")
    .update(
        [
            "Sym = `S` + (i % 4)",
            "Venue1 = 100 + Math.random()",
            "Venue2 = epochSeconds(Timestamp) % 60 < 30 ? 100 + Math.random() : 100.0",
        ]
    )
    .last_by("Sym")
)
```

### A firehose of new rows

A reversed append-only table puts the newest trade at the top and pushes everything else down. With position identity every visible row flashes on each tick. Pick `TradeId` as the row identity and the flashing stops, because trades never change once printed. The **Table activity** section shows the 20 rows/s being added, with a 60-second history.

```python
tape = (
    time_table("PT0.05S")
    .update(
        [
            "TradeId = ii",
            "Sym = `S` + (i % 8)",
            "Px = 100 + Math.random()",
            "Qty = (int)(Math.random() * 100)",
        ]
    )
    .reverse()
)
```

## Using it from your own JS code

The tracker and installer are exported, so other plugins and apps can reuse them. The JS package is not published to npm, so to use these today, build it from [source](https://github.com/mofojed/deephaven-live-plugins/tree/main/plugins/tick-heatmap/src/js).

### Add a heatmap to any grid

`installHeatmap` attaches a tracker to an `IrisGridModel` and returns a function that removes it again, which fits a React effect:

```tsx
import React, { useEffect, useMemo } from 'react';
import { IrisGrid, type IrisGridModel } from '@deephaven/iris-grid';
import { installHeatmap, TickTracker } from '@deephaven/js-plugin-tick-heatmap';

export function HeatmapGrid({ model }: { model: IrisGridModel }) {
  const tracker = useMemo(
    () =>
      new TickTracker({
        enabled: true,
        mode: 'rows',
        decayMs: 3000,
        keyColumns: ['Sym'],
      }),
    []
  );
  useEffect(() => installHeatmap(model, tracker), [model, tracker]);
  return <IrisGrid model={model} />;
}
```

### Change the settings of a grid's heatmap

When the plugin is loaded, every table model carries its tracker. Another plugin, for example a Table Options page that receives the `model`, can read it and change its settings. The grid repaints immediately.

```ts
import type { IrisGridModel } from '@deephaven/iris-grid';
import { getTracker } from '@deephaven/js-plugin-tick-heatmap';

export function highlightRowsBySym(model: IrisGridModel): void {
  getTracker(model)?.setSettings({
    enabled: true,
    mode: 'rows',
    keyColumns: ['Sym'],
  });
}
```

### Read change rates

```ts
import type { IrisGridModel } from '@deephaven/iris-grid';
import { getTracker } from '@deephaven/js-plugin-tick-heatmap';

/** Names of visible columns that haven't changed in the last `windowMs`. */
export function quietColumns(
  model: IrisGridModel,
  windowMs = 30_000
): string[] {
  const tracker = getTracker(model);
  if (tracker == null) {
    return [];
  }
  return tracker
    .columnRates(Date.now(), windowMs)
    .filter(rate => rate.changesPerSecond === 0)
    .map(rate => model.columns[rate.column].name);
}
```

`columnRates` covers columns that changed at least once since the tracker was installed, busiest first. `tableRate` reports rows added and removed per second, from updates recorded with `recordTableUpdate` (the Tick Heatmap page records them while it's open and the heatmap is on).

### Settings

| Setting      | Default   | Description                                                                 |
| ------------ | --------- | --------------------------------------------------------------------------- |
| `enabled`    | `false`   | Whether the overlay is drawn. Changes are tracked either way.               |
| `mode`       | `'cells'` | `'cells'` highlights changed cells, `'rows'` the whole row.                 |
| `upDown`     | `true`    | Green for numbers that went up and red for down, instead of a single color. |
| `decayMs`    | `1500`    | How long a change stays visible.                                            |
| `keyColumns` | `[]`      | Columns that identify a row. Empty means rows are identified by position.   |

## How it works

The plugin is a `WidgetMiddlewarePlugin` for `Table` widgets, on both the panel path (`IrisGridPanel`) and the widget path (`GridWidgetPlugin`). It:

1. Injects a `transformModel` that installs a tracker on the grid's model. The tracker diffs each viewport update against the previous one, and overrides `backgroundColorForCell` on the model to draw the heat. It composes with any upstream `transformModel`.
2. Injects a `transformTableOptions` that adds the Tick Heatmap page, composing with any upstream transform.

Only the rows in the viewport are compared, so the heatmap's cost does not depend on table size.

## Build

See [Development](https://github.com/mofojed/deephaven-live-plugins#development) in the repository README.
