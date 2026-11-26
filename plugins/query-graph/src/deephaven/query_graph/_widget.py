"""The QueryGraph widget and its client connection."""

from __future__ import annotations

import json
import logging
import sys
import threading
from typing import Any, Mapping, cast

from deephaven.execution_context import get_exec_ctx
from deephaven.plugin.object_type import BidirectionalObjectType, MessageStream
from deephaven.table import Table

from ._collector import (
    collector,
    last_notification_step,
    performance_config,
    table_entry_ids,
)
from ._model import MODES, Mode, NamedTable

logger = logging.getLogger(__name__)

NAME = "deephaven.query_graph.QueryGraph"
LIVE_INTERVAL_MILLIS = 5_000


class QueryGraph:
    """A live map of how tables derive from each other, and what each step costs.

    Display it in the IDE (assign it to a variable) to see the update graph lineage of
    your named tables, with each operation's share of update time, rows/second and a
    cost sparkline. Click an operation to see details, or open the table it produces.

    Args:
        tables: Tables to anchor the graph on, by name. Added to the tables found in
            ``scope``.
        scope: A namespace to find named tables in, such as ``globals()``. Defaults to
            the console's global scope. Names starting with ``_`` are ignored.
        mode: ``"named"`` shows named tables and everything they derive from.
            ``"all"`` shows every operation the performance logs know about.
        refresh_interval: Seconds between updates sent to the client.
    """

    def __init__(
        self,
        tables: Mapping[str, Table] | None = None,
        scope: Mapping[str, Any] | None = None,
        mode: Mode = "named",
        refresh_interval: float = 1.0,
    ):
        if mode not in MODES:
            raise ValueError(f"mode must be one of {MODES}, got {mode!r}")
        if refresh_interval <= 0:
            raise ValueError("refresh_interval must be positive")
        self.tables = dict(tables or {})
        self.scope = scope
        self.mode: Mode = mode
        self.refresh_interval = refresh_interval
        # Start collecting as soon as a graph exists, not when it is first opened.
        collector()

    def named_tables(self) -> dict[str, Table]:
        """The tables the graph is anchored on, by name."""
        scope = self.scope
        if scope is None:
            main = sys.modules.get("__main__")
            scope = vars(main) if main is not None else {}
        found = {
            name: value
            for name, value in list(scope.items())
            if isinstance(value, Table) and not name.startswith("_")
        }
        found.update(self.tables)
        return found

    def snapshot(
        self, mode: Mode | None = None, steps: dict[str, int] | None = None
    ) -> dict[str, Any]:
        """Render the graph as a JSON-friendly dictionary.

        Args:
            mode: Overrides the graph's mode.
            steps: Last seen update step per table name. Updated in place and used to
                flag tables that ticked since the previous snapshot.
        """
        named = []
        for name, table in self.named_tables().items():
            entry_ids = table_entry_ids(table)
            if entry_ids is None:
                continue
            ticked = False
            if steps is not None and table.is_refreshing:
                step = last_notification_step(table)
                ticked = name in steps and steps[name] != step
                steps[name] = step
            named.append(
                NamedTable(
                    name=name,
                    entry_ids=entry_ids,
                    size=table.size,
                    refreshing=table.is_refreshing,
                    ticked=ticked,
                )
            )
        graph = collector().build_graph(named, mode or self.mode)
        config = performance_config()
        warnings = []
        interval = config["reportIntervalMillis"]
        if interval is None or interval > LIVE_INTERVAL_MILLIS:
            warnings.append(
                f"Cost statistics refresh every {(interval or 60_000) / 1000:g}s. Start the "
                "server with -DUpdatePerformanceTracker.reportIntervalMillis=1000 for live "
                "statistics."
            )
        if config["minimumUpdateLogDurationNanos"] != 0:
            warnings.append(
                "Cheap operations are folded into 'Aggregated Small Updates' and may be "
                "missing. Start the server with "
                "-DQueryPerformance.minimumUpdateLogDurationNanos=0 for a complete graph."
            )
        if graph["missingLineage"]:
            warnings.append(
                "No lineage recorded yet for: "
                + ", ".join(graph["missingLineage"])
                + ". Lineage appears once an operation has ticked, and is only recorded "
                "for operations created after the plugin was loaded."
            )
        graph["config"] = config
        graph["warnings"] = warnings
        return graph


class QueryGraphType(BidirectionalObjectType):
    """Object type for :class:`QueryGraph`."""

    @property
    def name(self) -> str:
        return NAME

    def is_type(self, obj: Any) -> bool:
        return isinstance(obj, QueryGraph)

    def create_client_connection(
        self, obj: QueryGraph, connection: MessageStream
    ) -> MessageStream:
        return QueryGraphConnection(obj, connection)


class QueryGraphConnection(MessageStream):
    """Pushes graph snapshots to one client and answers its requests.

    Client messages are JSON objects:

    - ``{"type": "MODE", "mode": "named" | "all"}`` switches the graph mode.
    - ``{"type": "OPEN", "name": <table name>}`` replies with ``{"type": "TABLE"}``
      and the table as an exported reference.
    """

    def __init__(self, graph: QueryGraph, client: MessageStream):
        super().__init__()
        self._graph = graph
        self._client = client
        self._mode: Mode = graph.mode
        self._steps: dict[str, int] = {}
        self._exec_ctx = get_exec_ctx()
        self._lock = threading.Lock()
        self._closed = threading.Event()
        self._push()
        self._thread = threading.Thread(
            target=self._run, name="deephaven-query-graph", daemon=True
        )
        self._thread.start()

    def _run(self) -> None:
        while not self._closed.wait(self._graph.refresh_interval):
            self._push()

    def _send(
        self, message: dict[str, Any], references: list[Any] | None = None
    ) -> None:
        self._client.on_data(
            json.dumps(message, default=str).encode(), references or []
        )

    def _push(self) -> None:
        with self._lock:
            if self._closed.is_set():
                return
            try:
                with self._exec_ctx:
                    graph = self._graph.snapshot(self._mode, self._steps)
                self._send({"type": "GRAPH", **graph})
            except Exception:  # noqa: BLE001 - keep the connection alive
                logger.exception("Failed to send query graph")

    def on_data(self, payload: bytes, references: list[Any]) -> None:
        try:
            message = json.loads(bytes(payload).decode("utf-8") or "{}")
        except (UnicodeDecodeError, json.JSONDecodeError):
            logger.warning("Ignoring malformed query graph message")
            return
        kind = message.get("type")
        if kind == "MODE" and message.get("mode") in MODES:
            self._mode = cast(Mode, message["mode"])
            self._push()
        elif kind == "OPEN":
            name = message.get("name")
            table = self._graph.named_tables().get(name)
            with self._lock:
                if table is None:
                    self._send({"type": "ERROR", "message": f"No table named {name!r}"})
                else:
                    self._send({"type": "TABLE", "name": name}, [table])

    def on_close(self) -> None:
        self._closed.set()
