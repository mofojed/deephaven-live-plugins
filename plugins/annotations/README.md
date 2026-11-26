# Deephaven Plugin Annotations

Collaborative notes pinned to rows and cells of live Deephaven tables.

- Right-click a row to add a note to that row, to every selected row, or to a single cell.
- Annotated rows and cells are highlighted, and `Notes` / `LatestNote` columns are joined onto the table.
- Notes are keyed by the values of key columns, so they follow their row as it moves, ticks or is re-sorted.
- Notes are stored in a shared ticking table. Everyone viewing the same topic sees notes appear, resolve and disappear live.
- Notes can be resolved, reopened and deleted, and optionally persisted to a JSON Lines file.

This plugin is built on [deephaven.ui](https://github.com/deephaven/deephaven-plugins/tree/main/plugins/ui) and has no JavaScript of its own.

## Installation

```sh
pip install deephaven-plugin-annotations
```

## Usage

```python
from deephaven import time_table
from deephaven import annotations as ann

prices = (
    time_table("PT0.5S")
    .update(["Sym = `S` + (i % 6)", "Price = 100 + Math.random() * 10"])
    .last_by("Sym")
)

# A live grid with a notes side panel. Right-click a row or cell to add a note.
prices_notes = ann.annotated(prices, key_cols="Sym", topic="prices")

# Every note from every topic, as a live list of cards.
all_notes = ann.annotations_panel()

# The raw, ticking store (a keyed input table, editable from the grid).
notes_table = ann.default_store().table
```

Use the same `topic` in several views to share their notes, for example a positions view and a risk view keyed by the same `Account` column.

### Programmatic notes

```python
store = ann.default_store()
ids = store.add("prices", "S1", "Halted pending news", author="ops-bot")
store.add("prices", ["S2", "S3"], "Wide spreads", column="Price")
store.resolve(ids)
store.delete(ids)
```

Keys are the string value of each key column joined with `" | "`, for example `"AAPL | NYSE"` for `key_cols=["Sym", "Exchange"]`. Use `ann.compute_keys(table, key_cols)` to compute them from a table so they always match what the engine computes.

### Persistence

By default notes live in memory for the lifetime of the server. To persist them, either set `DEEPHAVEN_ANNOTATIONS_PATH` before the store is first used, or install a persistent store explicitly:

```python
ann.set_default_store(ann.AnnotationStore("/data/annotations.jsonl"))
```

The file is loaded on startup and rewritten (debounced) whenever the store changes, including edits made directly in the grid.

### Authors

On Deephaven Enterprise, notes default to the effective user. On Community Core, pass `author=` to `annotated`, or type a name in the note composer.

## Examples

### Rows keyed by several columns, shared by two views

A book of positions keyed by `Account` and `Sym`. Both views use the `"book"` topic, so a note added in one appears in the other. The risk view hides its side panel and only shows highlights and the `Notes` columns.

```python
from deephaven import time_table
from deephaven import annotations as ann

positions = (
    time_table("PT1S")
    .update(
        [
            "Account = `ACC` + (i % 3)",
            "Sym = `S` + (i % 4)",
            "Qty = (int)(Math.random() * 1000)",
            "PnL = (Math.random() - 0.5) * 2e6",
        ]
    )
    .last_by(["Account", "Sym"])
)
risk = positions.update("Exposure = Qty * 100.0")

positions_notes = ann.annotated(
    positions, key_cols=["Account", "Sym"], topic="book", author="trader"
)
risk_notes = ann.annotated(
    risk, key_cols=["Account", "Sym"], topic="book", show_notes=False
)
```

### A desk dashboard

```python
from deephaven import ui

desk = ui.dashboard(
    ui.row(
        ui.panel(
            ann.annotated(
                positions, ["Account", "Sym"], topic="book", show_notes=False
            ),
            title="Positions",
        ),
        ui.panel(ann.annotations_panel(topic="book"), title="Desk notes"),
    )
)
```

### Notes as data

Notes are ordinary ticking tables, so you can filter, join and aggregate them without any UI. Here every row of one account gets a note, then the rows with open notes are pulled out of the book:

```python
store = ann.default_store()

acc1_keys = [f"ACC1 | S{n}" for n in range(4)]
store.add("book", acc1_keys, "Account under review", author="risk")

flagged = (
    store.annotate(positions, ["Account", "Sym"], "book")
    .where("!isNull(Notes)")
    .view(["Account", "Sym", "PnL", "Notes", "LatestNote"])
)
book_summary = store.summary("book")
```

To compute keys from rows that already exist, use `ann.compute_keys`, for example `ann.compute_keys(positions.where("PnL < -900000"), ["Account", "Sym"])`.

### Notes written by alerts

With the [alerts plugin](../alerts/README.md), a rule can leave a note on the row that triggered it. Alert keys use the same `" | "` separator as annotation keys, so `alert.key` can be used directly when the rule's `by` columns match the annotation's `key_cols`.

```python
from deephaven import alerts


def note_breach(alert):
    store.add("book", alert.key, f"Auto: {alert.message}", author="alerts")


alerts.rule(
    positions,
    "abs(PnL) > 900000",
    name="Big PnL",
    by=["Account", "Sym"],
    cooldown="1m",
    message="{Account} {Sym} PnL {PnL:,.0f}",
    notify=["toast", note_breach],
)
```

## API

| Function / class                                                                        | Description                                                            |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `annotated(table, key_cols, topic="default", store=None, author=None, show_notes=True)` | Live grid with highlights, a context menu and a notes panel.           |
| `annotations_panel(store=None, topic=None, include_resolved=True)`                      | Live list of note cards.                                               |
| `AnnotationStore(persist_path=None)`                                                    | A store: `add`, `resolve`, `edit`, `delete`, `get`, `ids_for`.         |
| `AnnotationStore.annotate(table, key_cols, topic)`                                      | Join the open notes of a topic onto a table (no UI).                   |
| `AnnotationStore.summary(topic)`                                                        | Ticking per-key summary: `Key`, `Notes`, `LatestNote`, `LatestAuthor`. |
| `default_store()` / `set_default_store(store)`                                          | The process-wide shared store.                                         |
