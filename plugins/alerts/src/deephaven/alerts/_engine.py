"""The alert rule engine."""

from __future__ import annotations

import json
import logging
import queue
import re
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Sequence

import numpy as np
from deephaven import agg, dtypes as dht, input_table, new_table, ring_table
from deephaven.column import bool_col, datetime_col, string_col
from deephaven.execution_context import get_exec_ctx
from deephaven.liveness_scope import LivenessScope
from deephaven.stream.table_publisher import table_publisher
from deephaven.table import Table
from deephaven.table_listener import listen

from ._notifiers import (
    SEVERITIES,
    Alert,
    Notifier,
    NotifyTarget,
    normalize_notify,
)

logger = logging.getLogger(__name__)

KEY_SEPARATOR = " | "

EVENT_SCHEMA = {
    "Timestamp": dht.Instant,
    "Rule": dht.string,
    "Severity": dht.string,
    "Key": dht.string,
    "Message": dht.string,
    "Values": dht.string,
    "Notify": dht.string,
}

RULE_SCHEMA = {
    "Rule": dht.string,
    "Condition": dht.string,
    "By": dht.string,
    "Severity": dht.string,
    "Cooldown": dht.string,
    "Hold": dht.string,
    "Reset": dht.string,
    "Notify": dht.string,
    "Enabled": dht.bool_,
}

_SIMPLE_DURATION = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?\s*$", re.IGNORECASE)
_ISO_DURATION = re.compile(
    r"^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$",
    re.IGNORECASE,
)
_UNIT_SECONDS = {"ms": 0.001, "s": 1, "m": 60, "h": 3600, "d": 86400}


def parse_duration(value: float | int | timedelta | str | None) -> float | None:
    """Parse a duration into seconds.

    Accepts seconds as a number, a ``timedelta``, a simple string such as ``"500ms"``,
    ``"30s"``, ``"5m"``, ``"1h"`` or ``"1d"``, or an ISO-8601 duration such as ``"PT5M"``.
    """
    if value is None:
        return None
    if isinstance(value, timedelta):
        seconds = value.total_seconds()
    elif isinstance(value, (int, float)):
        seconds = float(value)
    elif isinstance(value, str):
        match = _SIMPLE_DURATION.match(value)
        iso = _ISO_DURATION.match(value.strip())
        if match:
            seconds = (
                float(match.group(1)) * _UNIT_SECONDS[(match.group(2) or "s").lower()]
            )
        elif iso and any(iso.groups()):
            d, h, m, s = (float(g) if g else 0.0 for g in iso.groups())
            seconds = d * 86400 + h * 3600 + m * 60 + s
        else:
            raise ValueError(f"Cannot parse duration {value!r}")
    else:
        raise TypeError(f"Unsupported duration type {type(value).__name__}")
    if seconds < 0:
        raise ValueError("Durations must not be negative")
    return seconds


def _format_duration(seconds: float | None) -> str | None:
    if seconds is None:
        return None
    return f"{seconds:g}s"


def _py(value: Any) -> Any:
    if isinstance(value, np.datetime64):
        return str(value)
    if isinstance(value, np.generic):
        return value.item()
    return value


class _Template(dict):
    def __missing__(self, key: str) -> str:
        return "{" + key + "}"


class AlertRule:
    """A rule that fires an alert when rows of a table start matching a condition.

    Create rules with :func:`deephaven.alerts.rule` or :meth:`AlertManager.add_rule`.

    The rule is edge-triggered: a row (or ``by`` key) fires when it *enters* the
    condition, not on every tick while the condition keeps holding. ``cooldown``,
    ``hold`` and ``reset`` refine that behavior to avoid alert storms.
    """

    def __init__(
        self,
        manager: AlertManager,
        name: str,
        table: Table,
        condition: str,
        by: Sequence[str],
        cooldown: float | None,
        hold: float | None,
        reset: str | None,
        severity: str,
        message: str | Callable[[dict[str, Any]], str] | None,
        notify_names: tuple[str, ...],
        notifiers: list[Notifier],
        fire_on_start: bool,
    ):
        self._manager = manager
        self.name = name
        self.condition = condition
        self.by = list(by)
        self.cooldown = cooldown
        self.hold = hold
        self.reset = reset
        self.severity = severity
        self.notify = notify_names
        self._message = message
        self._notifiers = notifiers
        self._fire_on_start = fire_on_start
        self._enabled = True
        self._lock = threading.RLock()
        self._counts: dict[str, int] = {}
        self._last_fired: dict[str, datetime] = {}
        self._disarmed: set[str] = set()
        self._pending: dict[str, tuple[datetime, dict[str, Any]]] = {}
        self.fired = 0
        self.suppressed = 0
        self.error: Exception | None = None
        self._handles: list[Any] = []
        self._scope = LivenessScope()
        try:
            with self._scope.open():
                self._matches = table.where(condition)
                self._resets = table.where(reset) if reset else None
                self._handles.append(
                    listen(
                        self._matches,
                        self._on_matches,
                        description=f"alert:{name}",
                        do_replay=True,
                        on_error=self._on_error,
                    )
                )
                if self._resets is not None:
                    self._handles.append(
                        listen(
                            self._resets,
                            self._on_resets,
                            description=f"alert-reset:{name}",
                            on_error=self._on_error,
                        )
                    )
        except Exception:
            self._release()
            raise

    @property
    def enabled(self) -> bool:
        """Whether the rule currently fires."""
        return self._enabled

    def enable(self) -> None:
        """Start firing again."""
        self._manager.set_enabled(self.name, True)

    def disable(self) -> None:
        """Stop firing. Matching rows are still tracked so ``hold`` and ``reset`` stay accurate."""
        self._manager.set_enabled(self.name, False)

    def remove(self) -> None:
        """Remove the rule from its manager."""
        self._manager.remove(self.name)

    def _set_enabled(self, enabled: bool) -> None:
        with self._lock:
            self._enabled = enabled
            if not enabled:
                self._pending.clear()

    def _release(self) -> None:
        for handle in self._handles:
            try:
                handle.stop()
            except Exception:  # noqa: BLE001
                logger.exception("Failed to stop listener for alert %s", self.name)
        self._handles = []
        self._scope.release()

    def _on_error(self, error: Exception) -> None:
        self.error = error
        logger.error("Alert rule %s failed: %s", self.name, error)

    def _key(self, arrays: dict[str, np.ndarray], i: int) -> str:
        if not self.by:
            return ""
        return KEY_SEPARATOR.join(str(_py(arrays[c][i])) for c in self.by)

    @staticmethod
    def _row(arrays: dict[str, np.ndarray], i: int) -> dict[str, Any]:
        return {col: _py(values[i]) for col, values in arrays.items()}

    @staticmethod
    def _size(arrays: dict[str, np.ndarray]) -> int:
        return len(next(iter(arrays.values()))) if arrays else 0

    def _on_matches(self, update: Any, is_replay: bool) -> None:
        now = datetime.now(timezone.utc)
        alerts: list[Alert] = []
        key_cols = self.by or None
        with self._lock:
            added = update.added()
            for i in range(self._size(added)):
                key = self._key(added, i)
                self._counts[key] = self._counts.get(key, 0) + 1
                if not is_replay or self._fire_on_start:
                    alert = self._enter(key, self._row(added, i), now)
                    if alert is not None:
                        alerts.append(alert)

            if not is_replay:
                removed = update.removed(key_cols or self._matches.column_names[:1])
                for i in range(self._size(removed)):
                    self._exit(self._key(removed, i))

                if self.by and any(c in update.modified_columns for c in self.by):
                    prev = update.modified_prev(self.by)
                    current = update.modified()
                    for i in range(self._size(current)):
                        old_key, new_key = self._key(prev, i), self._key(current, i)
                        if old_key == new_key:
                            continue
                        self._exit(old_key)
                        self._counts[new_key] = self._counts.get(new_key, 0) + 1
                        alert = self._enter(new_key, self._row(current, i), now)
                        if alert is not None:
                            alerts.append(alert)
        self._manager._emit(self, alerts)

    def _on_resets(self, update: Any, is_replay: bool) -> None:
        added = update.added(self.by or None)
        with self._lock:
            if not self.by:
                if self._size(added):
                    self._disarmed.discard("")
                return
            for i in range(self._size(added)):
                self._disarmed.discard(self._key(added, i))

    def _exit(self, key: str) -> None:
        count = self._counts.get(key, 0) - 1
        if count <= 0:
            self._counts.pop(key, None)
            self._pending.pop(key, None)
        else:
            self._counts[key] = count

    def _enter(self, key: str, values: dict[str, Any], now: datetime) -> Alert | None:
        if not self._enabled:
            return None
        if self.hold:
            if key not in self._pending:
                self._pending[key] = (now + timedelta(seconds=self.hold), values)
            return None
        return self._fire(key, values, now)

    def _fire(self, key: str, values: dict[str, Any], now: datetime) -> Alert | None:
        if key in self._disarmed:
            self.suppressed += 1
            return None
        last = self._last_fired.get(key)
        if (
            self.cooldown
            and last is not None
            and (now - last).total_seconds() < self.cooldown
        ):
            self.suppressed += 1
            return None
        self._last_fired[key] = now
        if self.reset:
            self._disarmed.add(key)
        self.fired += 1
        return Alert(
            rule=self.name,
            key=key,
            severity=self.severity,
            message=self._render(key, values),
            timestamp=now,
            values=values,
            notify=self.notify,
        )

    def _check_pending(self, now: datetime) -> list[Alert]:
        alerts = []
        with self._lock:
            for key, (deadline, values) in list(self._pending.items()):
                if now < deadline:
                    continue
                del self._pending[key]
                if self._enabled and self._counts.get(key, 0) > 0:
                    alert = self._fire(key, values, now)
                    if alert is not None:
                        alerts.append(alert)
        return alerts

    def _render(self, key: str, values: dict[str, Any]) -> str:
        if callable(self._message):
            return str(self._message(values))
        template = self._message
        if template is None:
            template = (
                "{rule} [{key}]: {condition}" if self.by else "{rule}: {condition}"
            )
        return template.format_map(
            _Template(values, rule=self.name, key=key, condition=self.condition)
        )

    def __repr__(self) -> str:
        return f"AlertRule(name={self.name!r}, condition={self.condition!r}, by={self.by!r})"


class AlertManager:
    """Owns alert rules, the alert history and notification delivery.

    Args:
        max_history: How many alerts :attr:`history` keeps.
    """

    def __init__(self, max_history: int = 10_000):
        self._exec_ctx = get_exec_ctx()
        self._rules: dict[str, AlertRule] = {}
        self._lock = threading.RLock()
        self._scope = LivenessScope()
        with self._scope.open():
            self._events, self._publisher = table_publisher("alerts", EVENT_SCHEMA)
            self._history = ring_table(self._events, max_history)
            self._rule_defs = input_table(RULE_SCHEMA, key_cols="Rule")
            stats = self._events.agg_by(
                [agg.count_("Fired"), agg.last("LastFired=Timestamp")], by=["Rule"]
            )
            self._rules_table = self._rule_defs.natural_join(
                stats, on=["Rule"], joins=["Fired", "LastFired"]
            )
        self._queue: queue.Queue = queue.Queue()
        self._closed = threading.Event()
        self._worker = threading.Thread(
            target=self._deliver, name="deephaven-alerts-notify", daemon=True
        )
        self._worker.start()
        self._ticker = threading.Thread(
            target=self._tick, name="deephaven-alerts-hold", daemon=True
        )
        self._ticker.start()

    @property
    def events(self) -> Table:
        """A blink table with each alert as it fires. Good for listeners."""
        return self._events

    @property
    def history(self) -> Table:
        """The most recent alerts, oldest first."""
        return self._history

    @property
    def rules_table(self) -> Table:
        """The rules with their settings, fired count and last fired time."""
        return self._rules_table

    @property
    def rules(self) -> dict[str, AlertRule]:
        """The active rules by name."""
        with self._lock:
            return dict(self._rules)

    def add_rule(
        self,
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
        """Add (or replace) a rule. See :func:`deephaven.alerts.rule`."""
        if severity not in SEVERITIES:
            raise ValueError(f"severity must be one of {SEVERITIES}, got {severity!r}")
        by_cols = [by] if isinstance(by, str) else list(by or [])
        missing = [c for c in by_cols if c not in table.column_names]
        if missing:
            raise ValueError(f"by columns {missing} are not in the table")
        name = name or (
            f"{condition} by {', '.join(by_cols)}" if by_cols else condition
        )
        names, notifiers = normalize_notify(notify)  # type: ignore[arg-type]
        cooldown_s = parse_duration(cooldown)
        hold_s = parse_duration(hold)
        with self._lock:
            self.remove(name)
            rule = AlertRule(
                self,
                name,
                table,
                condition,
                by_cols,
                cooldown_s,
                hold_s,
                reset,
                severity,
                message,
                names,
                notifiers,
                fire_on_start,
            )
            self._rules[name] = rule
        self._write_rule_def(rule)
        return rule

    def remove(self, name: str) -> bool:
        """Remove a rule by name. Returns whether it existed."""
        with self._lock:
            rule = self._rules.pop(name, None)
        if rule is None:
            return False
        rule._release()
        with self._exec_ctx:
            self._rule_defs.delete_async(new_table([string_col("Rule", [name])]))
        return True

    def set_enabled(self, name: str, enabled: bool) -> None:
        """Enable or disable a rule by name."""
        rule = self._get(name)
        rule._set_enabled(enabled)
        self._write_rule_def(rule)

    def test(self, name: str, message: str | None = None) -> Alert:
        """Send a test alert through a rule's channels, without evaluating it."""
        rule = self._get(name)
        alert = Alert(
            rule=rule.name,
            key="test",
            severity=rule.severity,
            message=message or f"Test alert for {rule.name}",
            timestamp=datetime.now(timezone.utc),
            notify=rule.notify,
        )
        self._emit(rule, [alert])
        return alert

    def close(self) -> None:
        """Remove every rule and stop the background threads."""
        for name in list(self.rules):
            self.remove(name)
        self._closed.set()
        self._queue.put(None)

    def _get(self, name: str) -> AlertRule:
        with self._lock:
            rule = self._rules.get(name)
        if rule is None:
            raise KeyError(f"No alert rule named {name!r}")
        return rule

    def _write_rule_def(self, rule: AlertRule) -> None:
        row = new_table(
            [
                string_col("Rule", [rule.name]),
                string_col("Condition", [rule.condition]),
                string_col("By", [", ".join(rule.by) or None]),
                string_col("Severity", [rule.severity]),
                string_col("Cooldown", [_format_duration(rule.cooldown)]),
                string_col("Hold", [_format_duration(rule.hold)]),
                string_col("Reset", [rule.reset]),
                string_col("Notify", [", ".join(rule.notify) or None]),
                bool_col("Enabled", [rule.enabled]),
            ]
        )
        # Async: rules may be created while the update graph lock is held.
        with self._exec_ctx:
            self._rule_defs.add_async(row)

    def _emit(self, rule: AlertRule, alerts: list[Alert]) -> None:
        if not alerts:
            return
        with self._exec_ctx:
            self._publisher.add(
                new_table(
                    [
                        datetime_col("Timestamp", [a.timestamp for a in alerts]),
                        string_col("Rule", [a.rule for a in alerts]),
                        string_col("Severity", [a.severity for a in alerts]),
                        string_col("Key", [a.key for a in alerts]),
                        string_col("Message", [a.message for a in alerts]),
                        string_col(
                            "Values",
                            [json.dumps(a.values, default=str) for a in alerts],
                        ),
                        string_col("Notify", [",".join(a.notify) for a in alerts]),
                    ]
                )
            )
        for alert in alerts:
            for notifier in rule._notifiers:
                self._queue.put((notifier, alert))

    def _deliver(self) -> None:
        while True:
            item = self._queue.get()
            if item is None:
                return
            notifier, alert = item
            try:
                # Run in the manager's context so callbacks can work with tables.
                with self._exec_ctx:
                    notifier.send(alert)
            except Exception:  # noqa: BLE001 - one failing channel must not stop the others
                logger.exception(
                    "Failed to deliver alert %s via %s",
                    alert.rule,
                    type(notifier).__name__,
                )

    def _tick(self) -> None:
        while not self._closed.wait(0.2):
            now = datetime.now(timezone.utc)
            for rule in list(self.rules.values()):
                if rule.hold:
                    try:
                        self._emit(rule, rule._check_pending(now))
                    except Exception:  # noqa: BLE001
                        logger.exception(
                            "Failed to check held alerts for %s", rule.name
                        )


_default_manager: AlertManager | None = None
_default_lock = threading.Lock()


def default_manager() -> AlertManager:
    """Return the process-wide alert manager, creating it on first use."""
    global _default_manager
    with _default_lock:
        if _default_manager is None:
            _default_manager = AlertManager()
        return _default_manager
