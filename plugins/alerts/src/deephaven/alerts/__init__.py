"""Alerts and watch rules for ticking Deephaven tables.

Define conditions on live tables and get notified when rows start matching them:
toasts in the UI, webhooks (Slack, Teams), logs or Python callbacks. Every alert is
also recorded in a ticking history table.

Example:

.. code-block:: python

    from deephaven import alerts

    alerts.rule(
        positions, "abs(PnL) > 1e6", by="Account", cooldown="5m", severity="critical"
    )
    alerts_panel = alerts.panel()
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any, Callable, Sequence

from deephaven.table import Table

from ._engine import (
    AlertManager,
    AlertRule,
    default_manager,
    parse_duration,
)
from ._notifiers import Alert, Callback, Log, Notifier, NotifyTarget, Webhook
from ._components import literal, panel, toaster, watch


def rule(
    table: Table,
    condition: str,
    name: str | None = None,
    by: str | Sequence[str] | None = None,
    cooldown: float | int | timedelta | str | None = "1m",
    hold: float | int | timedelta | str | None = None,
    reset: str | None = None,
    severity: str = "warning",
    message: str | Callable[[dict[str, Any]], str] | None = None,
    notify: NotifyTarget | Sequence[NotifyTarget] | None = ("toast",),
    fire_on_start: bool = False,
) -> AlertRule:
    """Alert when rows of a table start matching a condition.

    Rules are edge-triggered: a row (or ``by`` key) fires when it enters the condition,
    not on every tick while the condition keeps holding.

    Args:
        table: The table to watch. Usually ticking.
        condition: A Deephaven filter expression, for example ``"abs(PnL) > 1e6"``.
        name: The rule name. Defaults to the condition. Adding a rule with an existing
            name replaces it.
        by: Key column(s). Cooldown, hold and reset are tracked per key.
        cooldown: Minimum time between alerts for the same key. Accepts seconds,
            ``timedelta``, ``"30s"``/``"5m"``/``"1h"`` or ISO-8601 (``"PT5M"``).
        hold: Only fire if the key still matches after this long (debounce).
        reset: Hysteresis. After firing, a key only re-arms once a row matching this
            filter is seen, for example ``"abs(PnL) < 5e5"``.
        severity: ``"info"``, ``"warning"`` or ``"critical"``.
        message: A template such as ``"{Sym} at {Price}"`` (any column, plus ``{rule}``,
            ``{key}`` and ``{condition}``), or a function of the row values.
        notify: ``"toast"``, ``"log"``, a :class:`Webhook`, a :class:`Notifier`, a
            function taking an :class:`Alert`, or a list of these.
        fire_on_start: Whether rows that already match when the rule is created fire.

    Returns:
        The rule.
    """
    return default_manager().add_rule(
        table,
        condition,
        name=name,
        by=by,
        cooldown=cooldown,
        hold=hold,
        reset=reset,
        severity=severity,
        message=message,
        notify=notify,
        fire_on_start=fire_on_start,
    )


def remove(name: str) -> bool:
    """Remove a rule from the shared manager."""
    return default_manager().remove(name)


def rules() -> Table:
    """The shared manager's rules, with fired counts."""
    return default_manager().rules_table


def history() -> Table:
    """The shared manager's recent alerts."""
    return default_manager().history


def events() -> Table:
    """A blink table of alerts from the shared manager, as they fire."""
    return default_manager().events


__all__ = [
    "Alert",
    "AlertManager",
    "AlertRule",
    "Callback",
    "Log",
    "Notifier",
    "Webhook",
    "default_manager",
    "events",
    "history",
    "literal",
    "panel",
    "parse_duration",
    "remove",
    "rule",
    "rules",
    "toaster",
    "watch",
]
