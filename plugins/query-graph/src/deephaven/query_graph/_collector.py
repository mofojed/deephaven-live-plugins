"""Feeds :class:`LineageState` from the engine's performance logs."""

from __future__ import annotations

import logging
import re
import threading
from typing import Any

import jpy
import numpy as np
from deephaven import perfmon
from deephaven.constants import NULL_LONG
from deephaven.liveness_scope import LivenessScope
from deephaven.table import Table
from deephaven.table_listener import listen

from ._model import LineageState, Mode, NamedTable

logger = logging.getLogger(__name__)

_BaseTable = jpy.get_type("io.deephaven.engine.table.impl.BaseTable")
_Configuration = jpy.get_type("io.deephaven.configuration.Configuration")

INTERVAL_PROPERTY = "UpdatePerformanceTracker.reportIntervalMillis"
THRESHOLD_PROPERTY = "QueryPerformance.minimumUpdateLogDurationNanos"
SEED_ROWS = 20_000

_UPL_COLUMNS = [
    "EntryId",
    "EntryDescription",
    "EntryCallerLine",
    "UpdateGraph",
    "UsageNanos",
    "CpuNanos",
    "RowsAdded",
    "RowsRemoved",
    "RowsModified",
    "InvocationCount",
    "IntervalEndNanos = epochNanos(IntervalEndTime)",
    "IntervalNanos = epochNanos(IntervalEndTime) - epochNanos(IntervalStartTime)",
]
_UPL_NAMES = [c.split("=")[0].strip() for c in _UPL_COLUMNS]


def _py(value: Any) -> Any:
    if isinstance(value, np.generic):
        value = value.item()
    if value == NULL_LONG:
        return None
    return value


_ancestors_lock = threading.Lock()
_ancestors_scope: LivenessScope | None = None
_ancestors_log: Table | None = None


def ensure_ancestors_log() -> Table:
    """Start recording ancestry, and return the ancestors log.

    The log is an append-only view of a blink table, so it only holds entries published
    while it is alive. Keep it alive for the life of the process, from plugin startup.
    """
    global _ancestors_scope, _ancestors_log
    with _ancestors_lock:
        if _ancestors_log is None:
            scope = LivenessScope()
            with scope.open():
                _ancestors_log = perfmon.update_performance_ancestors_log()
            _ancestors_scope = scope
        return _ancestors_log


def performance_config() -> dict[str, int | None]:
    """The performance-log settings that affect how complete and live the graph is."""
    config = _Configuration.getInstance()
    interval = config.getLongWithDefault(INTERVAL_PROPERTY, -1)
    threshold = config.getLongWithDefault(THRESHOLD_PROPERTY, -1)
    return {
        "reportIntervalMillis": None if interval < 0 else interval,
        "minimumUpdateLogDurationNanos": None if threshold < 0 else threshold,
    }


def table_entry_ids(table: Table) -> tuple[int, ...] | None:
    """The performance entries that produce ``table``, or None if it isn't a BaseTable."""
    j_table = getattr(table, "j_table", None)
    if j_table is None or not _BaseTable.jclass.isInstance(j_table):
        return None
    return tuple(
        int(i)
        for i in jpy.cast(j_table, _BaseTable).parentPerformanceEntryIds().toArray()
    )


def last_notification_step(table: Table) -> int:
    """The update graph step the table last changed on."""
    return int(jpy.cast(table.j_table, _BaseTable).getLastNotificationStep())


class LineageCollector:
    """Listens to the update performance logs and maintains a :class:`LineageState`."""

    def __init__(self, history_size: int = 60):
        self._lock = threading.Lock()
        self.state = LineageState(history_size)
        self._scope = LivenessScope()
        with self._scope.open():
            ancestors = ensure_ancestors_log().view(
                [
                    "EntryId",
                    "EntryDescription",
                    "UpdateGraph",
                    "AncestorText = Ancestors == null ? `` : Ancestors.toString()",
                ]
            )
            upl = perfmon.update_performance_log().view(_UPL_COLUMNS)
            self._ingest_intervals(self._columns(upl.tail(SEED_ROWS).snapshot()))
            self._handles = [
                listen(ancestors, self._on_ancestors, do_replay=True),
                listen(upl, self._on_upl),
            ]

    @staticmethod
    def _columns(table: Table) -> dict[str, list[Any]]:
        columns: dict[str, list[Any]] = {name: [] for name in table.column_names}
        for chunk in table.iter_chunk_dict():
            for name, values in chunk.items():
                columns[name].extend(values)
        return columns

    def _on_ancestors(self, update: Any, is_replay: bool) -> None:
        added = update.added()
        rows = [
            (
                int(_py(entry_id)),
                None if description is None else str(description),
                [int(a) for a in re.findall(r"-?\d+", str(text or ""))],
                None if graph is None else str(graph),
            )
            for entry_id, description, text, graph in zip(
                added["EntryId"],
                added["EntryDescription"],
                added["AncestorText"],
                added["UpdateGraph"],
            )
        ]
        with self._lock:
            self.state.record_ancestors(rows)

    def _on_upl(self, update: Any, is_replay: bool) -> None:
        self._ingest_intervals(update.added())

    def _ingest_intervals(self, columns: dict[str, Any]) -> None:
        count = len(columns.get("EntryId", ()))
        intervals: dict[int, list[dict[str, Any]]] = {}
        for i in range(count):
            row = {name: _py(columns[name][i]) for name in _UPL_NAMES}
            intervals.setdefault(row["IntervalEndNanos"], []).append(row)
        with self._lock:
            for end in sorted(intervals):
                self.state.record_interval(end, intervals[end])

    def build_graph(self, named: list[NamedTable], mode: Mode) -> dict[str, Any]:
        """Render the current graph."""
        with self._lock:
            return self.state.build_graph(named, mode)


_collector: LineageCollector | None = None
_collector_lock = threading.Lock()


def collector() -> LineageCollector:
    """The process-wide collector, created on first use."""
    global _collector
    with _collector_lock:
        if _collector is None:
            _collector = LineageCollector()
        return _collector
