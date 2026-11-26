"""Collaborative annotations for live Deephaven tables.

Pin notes to rows and cells of ticking tables. Notes are stored in a shared
ticking table, so everyone viewing the same topic sees them appear live, and
they stay attached to their row as it moves or updates.

Example:

.. code-block:: python

    from deephaven import time_table
    from deephaven import annotations as ann

    prices = (
        time_table("PT1S")
        .update(["Sym = `S` + (i % 5)", "Price = Math.random()"])
        .last_by("Sym")
    )
    prices_notes = ann.annotated(prices, key_cols="Sym", topic="prices")
"""

from ._store import (
    AnnotationStore,
    KEY_SEPARATOR,
    compute_keys,
    current_user,
    default_store,
    key_formula,
    set_default_store,
)
from ._components import annotated, annotations_panel

__all__ = [
    "AnnotationStore",
    "KEY_SEPARATOR",
    "annotated",
    "annotations_panel",
    "compute_keys",
    "current_user",
    "default_store",
    "key_formula",
    "set_default_store",
]
