"""deephaven.ui components for alerts."""

from __future__ import annotations

from typing import Any, Dict, Sequence

from deephaven import ui
from deephaven.ui.types import ToastVariant
from deephaven.table import Table

from ._engine import AlertManager, default_manager
from ._notifiers import NotifyTarget

TOAST_VARIANTS: Dict[str, ToastVariant] = {
    "info": "info",
    "warning": "neutral",
    "critical": "negative",
}
TOAST_TIMEOUT_MS = 8000
MAX_TOASTS_PER_UPDATE = 3


def _cell_value(data: dict[str, Any], column: str) -> Any:
    # always_fetch_columns maps column name -> cell info ({"value", "text", ...}).
    cell = (data.get("always_fetch_columns") or {}).get(column)
    return cell.get("value") if isinstance(cell, dict) else cell


def literal(value: Any) -> str | None:
    """Return a Deephaven query-language literal for a value, or None if unsupported."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return repr(value) if value == value and abs(value) != float("inf") else None
    if isinstance(value, str) and "`" not in value:
        return f"`{value}`"
    return None


@ui.component
def toaster(manager: AlertManager | None = None) -> None:
    """Show a toast for each alert sent to the ``"toast"`` channel.

    Renders nothing. Include it in any component or dashboard to get alert toasts there.

    Args:
        manager: The alert manager to listen to. Defaults to the shared manager.
    """
    mgr = manager if manager is not None else default_manager()
    render_queue = ui.use_render_queue()

    def on_update(update: Any, is_replay: bool) -> None:
        if is_replay:
            return
        added = update.added(["Severity", "Message", "Notify"])
        toasts = [
            (str(message), str(severity))
            for message, severity, notify in zip(
                added["Message"], added["Severity"], added["Notify"]
            )
            if "toast" in str(notify or "").split(",")
        ]
        if not toasts:
            return
        shown, extra = (
            toasts[:MAX_TOASTS_PER_UPDATE],
            len(toasts) - MAX_TOASTS_PER_UPDATE,
        )

        def show() -> None:
            for message, severity in shown:
                ui.toast(
                    message,
                    variant=TOAST_VARIANTS.get(severity, "neutral"),
                    timeout=TOAST_TIMEOUT_MS,
                )
            if extra > 0:
                ui.toast(
                    f"+{extra} more alerts", variant="info", timeout=TOAST_TIMEOUT_MS
                )

        render_queue(show)

    ui.use_table_listener(mgr.events, on_update, [mgr])
    return None


SEVERITY_FORMATS = [
    ui.TableFormat(
        cols="Severity", if_="Severity == `critical`", background_color="red-600"
    ),
    ui.TableFormat(
        cols="Severity", if_="Severity == `warning`", background_color="orange-600"
    ),
    ui.TableFormat(
        cols="Severity", if_="Severity == `info`", background_color="blue-600"
    ),
]


@ui.component
def panel(manager: AlertManager | None = None, toasts: bool = True) -> ui.Element:
    """A live view of alert rules and fired alerts.

    Right-click a rule to enable, disable or remove it, or to send a test alert.

    Args:
        manager: The alert manager to show. Defaults to the shared manager.
        toasts: Whether to show toasts for new alerts.

    Returns:
        The panel element.
    """
    mgr = manager if manager is not None else default_manager()
    history = ui.use_memo(lambda: mgr.history.reverse(), [mgr])

    def rules_menu(data: Any) -> Any:
        if data.get("is_column_header"):
            return None
        name = _cell_value(data, "Rule")
        rule = mgr.rules.get(name) if name else None
        if rule is None:
            return None

        def send_test(_: Any) -> None:
            mgr.test(name)

        return [
            {
                "title": "Disable rule" if rule.enabled else "Enable rule",
                "icon": "vsBellSlash" if rule.enabled else "vsBell",
                "action": lambda _: mgr.set_enabled(name, not rule.enabled),
            },
            {"title": "Send test alert", "icon": "vsBellDot", "action": send_test},
            {
                "title": "Remove rule",
                "icon": "vsTrash",
                "action": lambda _: mgr.remove(name) and None,
            },
        ]

    return ui.flex(
        toaster(mgr) if toasts else None,
        ui.heading("Rules", level=4, margin=0, flex="none"),
        ui.view(
            ui.table(
                mgr.rules_table,
                context_menu=rules_menu,
                always_fetch_columns=["Rule"],
                format_=[
                    *SEVERITY_FORMATS,
                    ui.TableFormat(if_="!Enabled", color="gray-500"),
                ],
            ),
            flex=1,
            min_height=0,
        ),
        ui.heading("Alerts", level=4, margin=0, flex="none"),
        ui.view(
            ui.table(history, format_=SEVERITY_FORMATS, hidden_columns=["Notify"]),
            flex=2,
            min_height=0,
        ),
        direction="column",
        gap="size-100",
        height="100%",
    )


@ui.component
def watch(
    table: Table,
    by: str | Sequence[str] | None = None,
    manager: AlertManager | None = None,
    cooldown: float | str | None = "1m",
    severity: str = "warning",
    notify: NotifyTarget | Sequence[NotifyTarget] | None = ("toast",),
    toasts: bool = True,
) -> ui.Element:
    """Display a table whose context menu creates alert rules from a cell.

    Right-click a cell and choose *Create alert* to alert when the column crosses the
    clicked value, for every row or (with ``by``) for the clicked row only.

    Args:
        table: The table to watch.
        by: Key column(s). Alerts fire per key, and *this row only* rules are offered.
        manager: The alert manager to add rules to. Defaults to the shared manager.
        cooldown: Cooldown for created rules.
        severity: Severity for created rules.
        notify: Channels for created rules.
        toasts: Whether to show toasts for new alerts.

    Returns:
        The table element.
    """
    mgr = manager if manager is not None else default_manager()
    by_cols = [by] if isinstance(by, str) else list(by or [])

    def create(condition: str, name: str | None = None) -> None:
        try:
            rule = mgr.add_rule(
                table,
                condition,
                name=name,
                by=by_cols or None,
                cooldown=cooldown,
                severity=severity,
                notify=notify,
            )
        except Exception as e:  # noqa: BLE001 - surface failures to the user
            ui.toast(f"Could not create alert: {e}", variant="negative", timeout=5000)
            return
        ui.toast(f"Alert created: {rule.name}", variant="positive", timeout=5000)

    def menu(data: Any) -> Any:
        if data.get("is_column_header") or data.get("is_row_header"):
            return None
        column = data.get("column_name")
        value = data.get("value")
        value_literal = literal(value)
        if not column or value_literal is None:
            return None
        numeric = isinstance(value, (int, float)) and not isinstance(value, bool)
        ops = [">", "<", ">=", "<="] if numeric else ["==", "!="]
        text = data.get("text") or str(value)

        row_parts = []
        for col in by_cols:
            key_literal = literal(_cell_value(data, col))
            if key_literal is None:
                row_parts = []
                break
            row_parts.append(f"{col} == {key_literal}")
        row_condition = " && ".join(row_parts)
        row_label = ", ".join(str(_cell_value(data, c)) for c in by_cols)

        actions = []
        for op in ops:
            condition = f"{column} {op} {value_literal}"
            actions.append(
                {
                    "title": f"When {column} {op} {text}",
                    "action": lambda _d, c=condition: create(c),
                }
            )
            if row_condition:
                actions.append(
                    {
                        "title": f"When {column} {op} {text} ({row_label} only)",
                        "action": lambda _d, c=condition: create(
                            f"{row_condition} && {c}", f"{row_label}: {c}"
                        ),
                    }
                )
        return {"title": "Create alert", "icon": "vsBell", "actions": actions}

    return ui.flex(
        toaster(mgr) if toasts else None,
        ui.table(table, context_menu=menu, always_fetch_columns=by_cols or None),
        direction="column",
        height="100%",
    )
