"""A live map of table lineage and update cost.

Example:

.. code-block:: python

    from deephaven.query_graph import query_graph

    graph = query_graph()
"""

from __future__ import annotations

from typing import Any, Mapping

from deephaven.table import Table

from ._model import LineageState, NamedTable, describe
from ._widget import QueryGraph, QueryGraphType


def query_graph(
    tables: Mapping[str, Table] | None = None,
    scope: Mapping[str, Any] | None = None,
    mode: str = "named",
    refresh_interval: float = 1.0,
) -> QueryGraph:
    """Create a live map of how tables derive from each other and what each step costs.

    Args:
        tables: Tables to anchor the graph on, by name, in addition to those in ``scope``.
        scope: Where to find named tables, such as ``globals()``. Defaults to the
            console's global scope.
        mode: ``"named"`` (named tables and their ancestors) or ``"all"`` (every
            operation in the performance logs). Can be switched in the UI.
        refresh_interval: Seconds between updates sent to the client.

    Returns:
        The graph widget.
    """
    return QueryGraph(
        tables=tables,
        scope=scope,
        mode=mode,  # type: ignore[arg-type]
        refresh_interval=refresh_interval,
    )


__all__ = [
    "LineageState",
    "NamedTable",
    "QueryGraph",
    "QueryGraphType",
    "describe",
    "query_graph",
]
