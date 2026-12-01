# Deephaven Plugin Query Graph

A live map of how your tables derive from each other, and what each step costs.

![Query graph](https://raw.githubusercontent.com/mofojed/deephaven-live-plugins/main/plugins/query-graph/docs/query-graph.png)

- Nodes are update graph operations (`where`, `update`, `aggBy`, `naturalJoin`, time tables, ...). Named tables are labeled with their variable names.
- Edges show lineage. Edges out of operations that ticked in the last interval are animated.
- Each node shows its share of update time and rows/second for the last performance interval. Borders and bars are colored by cost, so the hot spot in a slow dashboard stands out.
- Click a node for details: the full operation description, CPU time, rows added/removed/modified, a sparkline of recent cost, and its inputs and outputs.
- Double-click a named node, or use **Open**, to open the table in a new panel.
- Switch between **Named tables** (named tables and everything upstream of them) and **All operations**.

The graph is built from Deephaven's own performance logs (`update_performance_log` and `update_performance_ancestors_log`), so it reflects what the engine actually runs.

## Installation

```sh
pip install deephaven-plugin-query-graph
```

For a complete, live graph, start the server with:

```
-DUpdatePerformanceTracker.reportIntervalMillis=1000
-DQueryPerformance.minimumUpdateLogDurationNanos=0
```

The first refreshes statistics every second instead of every minute. The second logs every operation, instead of folding cheap ones into "Aggregated Small Updates". The graph shows a warning while either is not set.

Lineage is recorded from the moment the plugin loads at server startup, so operations created before then (for example by an earlier session in the same process) have no edges.

## Usage

```python
from deephaven import agg, time_table
from deephaven.query_graph import query_graph

trades = time_table("PT0.02S").update(
    [
        "Sym = `S` + (i % 6)",
        "Qty = (int)(Math.random() * 100)",
        "Px = 100 + Math.random()",
    ]
)
big_trades = trades.where("Qty > 80")
volume = trades.agg_by([agg.sum_("Qty"), agg.avg("AvgPx=Px")], by="Sym")
big_volume = big_trades.agg_by([agg.count_("BigCount")], by="Sym")
summary = volume.natural_join(big_volume, on="Sym")

graph = query_graph()
```

### Options

| Argument           | Description                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `tables`           | Extra tables to anchor the graph on, by name.                                               |
| `scope`            | Where to look for named tables, for example `globals()`. Defaults to the console's globals. |
| `mode`             | `"named"` (default) or `"all"`. Can be switched in the UI.                                  |
| `refresh_interval` | Seconds between updates sent to the client. Defaults to `1.0`.                              |

## Examples

### Find the step that makes a dashboard slow

Two branches compute from the same ticking source. One calls a Python function for every row, which is far more expensive than a built-in formula. In the graph, the `scored` node (`Update · Risk`) turns red and shows the biggest share of update time, while its sibling `notional` stays green.

```python
from deephaven import agg, time_table
from deephaven.query_graph import query_graph


def risk_score(qty: int, px: float) -> float:
    total = 0.0
    for i in range(1, 50_000):
        total += (qty * px) % i
    return total


orders = time_table("PT0.01S").update(
    [
        "Sym = `S` + (i % 20)",
        "Qty = (int)(Math.random() * 100)",
        "Px = 100 + Math.random()",
    ]
)
notional = orders.update("Notional = Qty * Px")  # cheap: compiled formula
scored = orders.update("Risk = risk_score(Qty, Px)")  # expensive: Python per row
risk_by_sym = scored.agg_by([agg.sum_("Risk"), agg.sum_("Qty")], by="Sym")

graph = query_graph()
```

Click the hot node to see its CPU time, rows/second and recent cost, then double-click `risk_by_sym` to open the table it feeds.

### Show only the tables you care about

By default the graph is anchored on every named table in the console. Pass `tables=` and an empty `scope` to anchor it on just a few. Everything upstream of them is still shown.

```python
risk_graph = query_graph(tables={"risk_by_sym": risk_by_sym}, scope={})
```

### See every operation, named or not

`mode="all"` shows every operation the performance logs know about, including intermediate tables you never assigned to a variable. You can also switch modes in the toolbar.

```python
everything = query_graph(mode="all")
```

### Put the graph next to the tables in a dashboard

The graph is a regular widget, so it can sit in a [deephaven.ui](https://github.com/deephaven/deephaven-plugins/tree/main/plugins/ui) panel next to the tables it describes.

```python
from deephaven import ui

lineage_dashboard = ui.dashboard(
    ui.row(
        ui.panel(query_graph(), title="Lineage"),
        ui.column(
            ui.panel(risk_by_sym, title="Risk by symbol"),
            ui.panel(notional, title="Notional"),
        ),
    )
)
```

### Read the graph from code

`snapshot()` returns the same nodes and edges the UI draws, as plain Python data. For example, print the five most expensive operations from the last interval:

```python
snap = graph.snapshot()
print(f"Update graph busy: {snap['totalUsage']:.1%}")
for node in sorted(snap["nodes"], key=lambda n: n["usage"], reverse=True)[:5]:
    names = ", ".join(node["names"]) or "(unnamed)"
    print(
        f"{node['usage']:6.2%}  {node['rowsPerSecond']:8.0f} rows/s  "
        f"{node['label']} {node['subtitle']}  -> {names}"
    )
```

Statistics come from the last completed performance interval, so wait a couple of seconds after creating tables before reading them.

Each node has:

| Key                                                                        | Description                                                                                |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `id`, `entryId`                                                            | Node id, and the performance log entry id (`None` for tables with no entry).               |
| `label`, `subtitle`, `description`                                         | Short operation name (`where`, `aggBy`, ...), its arguments, and the full log description. |
| `kind`                                                                     | `"op"`, `"source"`, `"table"` (no update graph entry) or `"unknown"`.                      |
| `names`                                                                    | Variable names of the tables this operation produces.                                      |
| `size`                                                                     | Row count of the named table, if any.                                                      |
| `usage`                                                                    | Fraction of the interval's wall time spent in this operation.                              |
| `usageNanos`, `cpuNanos`                                                   | Wall and CPU time in the last interval.                                                    |
| `rowsAdded`, `rowsRemoved`, `rowsModified`, `rowsPerSecond`, `invocations` | Work done in the last interval.                                                            |
| `history`                                                                  | `usage` for each recent interval, oldest first.                                            |
| `idle`                                                                     | Whether the operation did no work in the last interval.                                    |

The snapshot also has `edges` (`source` → `target` node ids), `totalUsage`, `intervalNanos` and `warnings`.
