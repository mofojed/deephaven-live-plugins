# Deephaven Plugin Alerts

Watch rules and notifications for ticking Deephaven tables.

- Define conditions on live tables with ordinary Deephaven filter expressions.
- Rules are **edge-triggered**: a row, or a `by` key, fires when it _enters_ the condition, not on every tick while it stays there.
- Avoid alert storms with a per-key **cooldown**, a **hold** time (the condition must persist before firing), and **reset** hysteresis (re-arm only after a reset condition is seen).
- Send alerts to UI toasts, webhooks (Slack, Microsoft Teams, or raw JSON), the log, or any Python function.
- Every alert is recorded in a ticking history table, and every rule appears in a ticking rules table with its fired count.
- Create rules from a grid: right-click a cell and choose **Create alert**.

This plugin is built on [deephaven.ui](https://github.com/deephaven/deephaven-plugins/tree/main/plugins/ui) and has no JavaScript of its own.

## Installation

```sh
pip install deephaven-plugin-alerts
```

## Usage

```python
from deephaven import time_table
from deephaven import alerts

prices = (
    time_table("PT0.5S")
    .update(["Sym = `S` + (i % 6)", "Price = 100 + Math.random() * 10"])
    .last_by("Sym")
)

alerts.rule(
    prices,
    "Price > 109",
    name="Price spike",
    by="Sym",
    cooldown="10s",
    severity="critical",
    message="{Sym} spiked to {Price:.2f}",
)

# Rules, fired alerts and toasts in one panel. Right-click a rule to disable it,
# remove it, or send a test alert.
alerts_panel = alerts.panel()

# A grid whose context menu creates rules from the clicked cell.
watch_prices = alerts.watch(prices, by="Sym")
```

### Rule options

| Argument        | Description                                                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `condition`     | A Deephaven filter, for example `"abs(PnL) > 1e6"`.                                                                                |
| `by`            | Key column(s). Cooldown, hold and reset are tracked per key.                                                                       |
| `cooldown`      | Minimum time between alerts for one key. Seconds, `timedelta`, `"30s"`, `"5m"`, `"1h"` or ISO-8601 (`"PT5M"`). Defaults to `"1m"`. |
| `hold`          | Only fire if the key still matches after this long (debounce).                                                                     |
| `reset`         | Hysteresis: after firing, a key re-arms only once a row matches this filter, for example `"abs(PnL) < 5e5"`.                       |
| `severity`      | `"info"`, `"warning"` (default) or `"critical"`.                                                                                   |
| `message`       | A template using any column plus `{rule}`, `{key}` and `{condition}`, or a function of the row values.                             |
| `notify`        | `"toast"` (default), `"log"`, a `Webhook`, a `Notifier`, a function taking an `Alert`, or a list of these.                         |
| `fire_on_start` | Whether rows that already match when the rule is created fire. Defaults to `False`.                                                |

Adding a rule with an existing name replaces it, so re-running a script does not duplicate rules.

### Notifications

```python
positions = (
    time_table("PT1S")
    .update(
        [
            "Account = `ACC` + (i % 3)",
            "PnL = (Math.random() - 0.5) * 3e6",
        ]
    )
    .last_by("Account")
)

alerts.rule(
    positions,
    "abs(PnL) > 1e6",
    by="Account",
    reset="abs(PnL) < 5e5",
    severity="critical",
    notify=[
        "toast",
        alerts.Webhook("https://hooks.slack.com/services/..."),
        alerts.Webhook("https://example.webhook.office.com/...", format="teams"),
        lambda alert: print(alert.to_dict()),
    ],
)
```

Webhooks and callbacks run on a background thread, so a slow endpoint never blocks the update graph. They run in the execution context the rules were created in, so a callback can create, filter and update tables.

Toasts are shown by UI components: `alerts.panel()`, `alerts.watch(...)`, or `alerts.toaster()`, which renders nothing and can be dropped into any `deephaven.ui` component.

### Tables

| Function           | Description                                                                |
| ------------------ | -------------------------------------------------------------------------- |
| `alerts.rules()`   | Ticking table of rules with their settings, `Fired` count and `LastFired`. |
| `alerts.history()` | Ticking table of the most recent alerts, including the triggering row.     |
| `alerts.events()`  | Blink table of alerts as they fire. Use it to build your own reactions.    |

### Managing rules

```python
rule = alerts.rule(prices, "Price < 100", by="Sym")
rule.disable()
rule.enable()
rule.remove()  # or alerts.remove("Price < 100")
```

For an isolated set of rules (for example in tests), create an `alerts.AlertManager()` and call `add_rule` on it.

## Examples

### Ignore blips with `hold`

A spread that widens for a single tick is usually noise. With `hold`, the rule only fires if the key still matches 3 seconds after it first did. Here every symbol has random one-tick blips, which are ignored, while `S2`'s spread stays wide for 6 seconds out of every 20, which fires.

```python
quotes = (
    time_table("PT0.2S")
    .update(
        [
            "Sym = `S` + (i % 5)",
            "Bid = 100 + Math.random()",
            "Wide = (Sym == `S2` && epochSeconds(Timestamp) % 20 < 6) || Math.random() < 0.1",
            "Ask = Bid + (Wide ? 0.8 : 0.02)",
        ]
    )
    .last_by("Sym")
)

alerts.rule(
    quotes,
    "Ask - Bid > 0.5",
    name="Wide spread",
    by="Sym",
    hold="3s",
    message="{Sym} spread wide for 3s: {Bid:.2f} x {Ask:.2f}",
)
```

### Build the message in Python

`message` can be a function of the triggering row, for anything a format string can't do:

```python
def describe_pnl(row):
    direction = "gain" if row["PnL"] > 0 else "loss"
    return f"{row['Account']}: {direction} of ${abs(row['PnL']):,.0f}"


alerts.rule(
    positions,
    "abs(PnL) > 1.4e6",
    name="Large PnL move",
    by="Account",
    severity="info",
    message=describe_pnl,
)
```

### Send alerts somewhere new

Subclass `Notifier` to deliver alerts anywhere, such as a file, a database or a pager. `send` runs on a background thread, so it can block.

```python
import os
import tempfile


class CsvNotifier(alerts.Notifier):
    name = "csv"

    def __init__(self, path):
        self.path = path

    def send(self, alert):
        with open(self.path, "a") as f:
            f.write(
                f"{alert.timestamp.isoformat()},{alert.rule},{alert.key},{alert.message}\n"
            )


alerts_csv = os.path.join(tempfile.gettempdir(), "alerts.csv")
alerts.rule(
    quotes,
    "Bid > 100.95",
    name="High bid",
    by="Sym",
    notify=["toast", CsvNotifier(alerts_csv)],
)
```

### Analyze alerts like any other data

The history and rules are ticking tables, so the usual table operations apply. For example, which rules are noisiest, and how many alerts each one fires per minute:

```python
noisiest_rules = alerts.rules().sort_descending("Fired")

alerts_per_minute = (
    alerts.history()
    .update_view("Minute = lowerBin(Timestamp, MINUTE)")
    .count_by("Count", by=["Minute", "Rule"])
)
```

### Toasts in your own components

`alerts.toaster()` renders nothing, and shows a toast for each new alert. Add it to any `deephaven.ui` component:

```python
from deephaven import ui


@ui.component
def trading_screen():
    return ui.flex(
        alerts.toaster(),
        ui.table(quotes),
        ui.table(positions),
        direction="column",
    )


screen = trading_screen()
```

### A separate set of rules

Each `AlertManager` has its own rules, history and panel. Use one to keep a team's rules apart, or in tests.

```python
ops = alerts.AlertManager()
ops.add_rule(quotes, "Bid < 100.05", name="Low bid", by="Sym", notify="log")
ops_panel = alerts.panel(ops)
```
