"""Pure (engine-free) lineage graph state, built from performance log rows."""

from __future__ import annotations

import re
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Iterable, Literal

Mode = Literal["named", "all"]
MODES: tuple[str, ...] = ("named", "all")
SMALL_UPDATES = "Aggregated Small Updates"
_OP_PATTERN = re.compile(
    r"^\s*(?:(?:left|right)Table:\s*)?([A-Za-z_][\w.]*)\s*\((.*)\)\s*$", re.S
)
_MAX_SUBTITLE = 48


@dataclass
class EntryStats:
    """Cost of one performance entry during one interval."""

    usage_nanos: int = 0
    cpu_nanos: int = 0
    rows_added: int = 0
    rows_removed: int = 0
    rows_modified: int = 0
    invocations: int = 0
    interval_nanos: int = 0

    @property
    def usage(self) -> float:
        """Fraction of the interval's wall time spent in this entry."""
        return (
            self.usage_nanos / self.interval_nanos if self.interval_nanos > 0 else 0.0
        )

    def rows_per_second(self) -> float:
        """Rows added, removed or modified per second."""
        if self.interval_nanos <= 0:
            return 0.0
        rows = self.rows_added + self.rows_removed + self.rows_modified
        return rows * 1e9 / self.interval_nanos


@dataclass
class EntryInfo:
    """What is known about a performance entry."""

    entry_id: int
    description: str = ""
    caller_line: str | None = None
    update_graph: str | None = None
    ancestors: tuple[int, ...] = ()
    has_ancestry: bool = False


@dataclass
class NamedTable:
    """A named table and the performance entries that produce it."""

    name: str
    entry_ids: tuple[int, ...]
    size: int
    refreshing: bool
    ticked: bool = False


def describe(description: str) -> tuple[str, str]:
    """Split an entry description into a short operation label and a subtitle.

    ``"where([X % 2 == 0])"`` becomes ``("where", "X % 2 == 0")``, and aggregations
    become ``("aggBy", "by Sym")``.
    """
    match = _OP_PATTERN.match(description or "")
    if not match:
        text = " ".join((description or "").split())
        return (text[:_MAX_SUBTITLE] or "?", "")
    op, args = match.group(1), " ".join(match.group(2).split())
    if op == "by":
        keys = re.search(r"\[([^\[\]]*)\]\s*$", args)
        return ("aggBy", f"by {keys.group(1)}" if keys and keys.group(1) else "")
    if args.startswith("[") and args.endswith("]") and args.count("[") == 1:
        args = args[1:-1]
    if len(args) > _MAX_SUBTITLE:
        args = args[: _MAX_SUBTITLE - 1] + "…"
    return (op, args)


def _kind(info: EntryInfo) -> str:
    # Sources (time tables, publishers, ...) never appear in the ancestors log.
    if info.ancestors:
        return "op"
    return "source" if info.has_ancestry or info.description else "unknown"


class LineageState:
    """Accumulates entries, ancestry and per-interval cost, and renders the graph."""

    def __init__(self, history_size: int = 60):
        self.history_size = history_size
        self.entries: dict[int, EntryInfo] = {}
        self.latest: dict[int, EntryStats] = {}
        self.small_updates = EntryStats()
        self.history: dict[int, deque] = {}
        self.interval_end: int | None = None
        self.interval_nanos: int = 0

    def _entry(self, entry_id: int) -> EntryInfo:
        info = self.entries.get(entry_id)
        if info is None:
            info = self.entries[entry_id] = EntryInfo(entry_id)
        return info

    def record_ancestors(
        self, rows: Iterable[tuple[int, str | None, Iterable[int], str | None]]
    ) -> None:
        """Record ``(entry_id, description, ancestor_ids, update_graph)`` rows."""
        for entry_id, description, ancestors, update_graph in rows:
            info = self._entry(int(entry_id))
            if description:
                info.description = description
            if update_graph:
                info.update_graph = update_graph
            info.ancestors = tuple(int(a) for a in ancestors)
            info.has_ancestry = True

    def record_interval(self, end_nanos: int, rows: Iterable[dict[str, Any]]) -> None:
        """Record every update-performance row of one interval.

        Rows have ``EntryId`` (None for the aggregated small updates), ``EntryDescription``,
        ``EntryCallerLine``, ``UpdateGraph``, ``UsageNanos``, ``CpuNanos``, ``RowsAdded``,
        ``RowsRemoved``, ``RowsModified``, ``InvocationCount`` and ``IntervalNanos``.
        Re-recording the latest interval merges into it instead of adding history.
        """
        is_new = self.interval_end is None or end_nanos > self.interval_end
        if self.interval_end is not None and end_nanos < self.interval_end:
            return
        if is_new:
            self.latest = {}
            self.small_updates = EntryStats()
            self.interval_end = end_nanos
        for row in rows:
            stats = EntryStats(
                usage_nanos=int(row.get("UsageNanos") or 0),
                cpu_nanos=int(row.get("CpuNanos") or 0),
                rows_added=int(row.get("RowsAdded") or 0),
                rows_removed=int(row.get("RowsRemoved") or 0),
                rows_modified=int(row.get("RowsModified") or 0),
                invocations=int(row.get("InvocationCount") or 0),
                interval_nanos=int(row.get("IntervalNanos") or 0),
            )
            self.interval_nanos = max(self.interval_nanos, stats.interval_nanos)
            entry_id = row.get("EntryId")
            if entry_id is None:
                if row.get("EntryDescription") == SMALL_UPDATES:
                    self.small_updates = stats
                continue
            info = self._entry(int(entry_id))
            info.description = info.description or row.get("EntryDescription") or ""
            info.caller_line = row.get("EntryCallerLine") or info.caller_line
            info.update_graph = info.update_graph or row.get("UpdateGraph")
            self.latest[int(entry_id)] = stats
        if is_new:
            for entry_id in self.entries:
                history = self.history.get(entry_id)
                if history is None:
                    history = self.history[entry_id] = deque(maxlen=self.history_size)
                stats = self.latest.get(entry_id)
                history.append(round(stats.usage, 6) if stats else 0.0)

    def _closure(self, anchors: Iterable[int]) -> set[int]:
        seen: set[int] = set()
        stack = list(anchors)
        while stack:
            entry_id = stack.pop()
            if entry_id in seen:
                continue
            seen.add(entry_id)
            info = self.entries.get(entry_id)
            if info is not None:
                stack.extend(info.ancestors)
        return seen

    def build_graph(
        self, named: Iterable[NamedTable], mode: Mode = "named"
    ) -> dict[str, Any]:
        """Render the graph as a JSON-friendly dictionary of nodes and edges."""
        if mode not in MODES:
            raise ValueError(f"mode must be one of {MODES}, got {mode!r}")
        named = list(named)
        names_by_entry: dict[int, list[NamedTable]] = {}
        for table in named:
            for entry_id in table.entry_ids:
                names_by_entry.setdefault(entry_id, []).append(table)

        if mode == "all":
            ids = set(self.entries) | set(names_by_entry)
            for info in list(self.entries.values()):
                ids.update(info.ancestors)
        else:
            ids = self._closure(names_by_entry)

        nodes = []
        for entry_id in sorted(ids):
            info = self.entries.get(entry_id) or EntryInfo(entry_id)
            stats = self.latest.get(entry_id)
            tables = names_by_entry.get(entry_id, [])
            label, subtitle = describe(info.description)
            if not info.description and tables:
                label, subtitle = tables[0].name, ""
            nodes.append(
                {
                    "id": str(entry_id),
                    "entryId": entry_id,
                    "label": label,
                    "subtitle": subtitle,
                    "description": info.description,
                    "callerLine": info.caller_line,
                    "updateGraph": info.update_graph,
                    "kind": _kind(info),
                    "names": [t.name for t in tables],
                    "size": tables[0].size if tables else None,
                    "ticked": any(t.ticked for t in tables),
                    "idle": stats is None,
                    "usage": stats.usage if stats else 0.0,
                    "cpuNanos": stats.cpu_nanos if stats else 0,
                    "usageNanos": stats.usage_nanos if stats else 0,
                    "rowsAdded": stats.rows_added if stats else 0,
                    "rowsRemoved": stats.rows_removed if stats else 0,
                    "rowsModified": stats.rows_modified if stats else 0,
                    "rowsPerSecond": stats.rows_per_second() if stats else 0.0,
                    "invocations": stats.invocations if stats else 0,
                    "history": list(self.history.get(entry_id, ())),
                }
            )

        for table in named:
            if not table.entry_ids:
                nodes.append(
                    {
                        "id": f"table:{table.name}",
                        "entryId": None,
                        "label": table.name,
                        "subtitle": "ticking table"
                        if table.refreshing
                        else "static table",
                        "description": "",
                        "callerLine": None,
                        "updateGraph": None,
                        "kind": "table",
                        "names": [table.name],
                        "size": table.size,
                        "ticked": table.ticked,
                        "idle": True,
                        "usage": 0.0,
                        "cpuNanos": 0,
                        "usageNanos": 0,
                        "rowsAdded": 0,
                        "rowsRemoved": 0,
                        "rowsModified": 0,
                        "rowsPerSecond": 0.0,
                        "invocations": 0,
                        "history": [],
                    }
                )

        edges = [
            {"source": str(a), "target": str(entry_id)}
            for entry_id in sorted(ids)
            for a in (self.entries.get(entry_id) or EntryInfo(entry_id)).ancestors
            if a in ids
        ]
        total = (
            sum(s.usage_nanos for s in self.latest.values())
            + self.small_updates.usage_nanos
        )
        return {
            "mode": mode,
            "nodes": nodes,
            "edges": edges,
            "intervalNanos": self.interval_nanos,
            "intervalEnd": self.interval_end,
            "totalUsage": total / self.interval_nanos if self.interval_nanos else 0.0,
            "smallUpdatesUsage": self.small_updates.usage,
            "missingLineage": sorted(
                {t.name for t in named for e in t.entry_ids if e not in self.entries}
            ),
        }
