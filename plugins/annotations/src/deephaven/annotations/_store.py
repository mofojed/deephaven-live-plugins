"""Shared, ticking storage for annotations."""

from __future__ import annotations

import json
import logging
import os
import threading
import uuid
from datetime import datetime, timezone
import functools
from typing import Any, Callable, Iterable, Sequence, TypeVar

from deephaven import agg, dtypes as dht, input_table, new_table
from deephaven.column import bool_col, datetime_col, string_col
from deephaven.execution_context import get_exec_ctx
from deephaven.table import Table
from deephaven.table_listener import listen

logger = logging.getLogger(__name__)

KEY_SEPARATOR = " | "
"""Separator placed between key column values in an annotation key."""

KEY_COLUMN = "__AnnKey"
COLS_COLUMN = "__AnnCols"
ROW_FLAG_COLUMN = "__AnnRow"
NOTES_COLUMN = "Notes"
LATEST_COLUMN = "LatestNote"
INTERNAL_COLUMNS = (KEY_COLUMN, COLS_COLUMN, ROW_FLAG_COLUMN)

SCHEMA = {
    "Id": dht.string,
    "Topic": dht.string,
    "Key": dht.string,
    "Column": dht.string,
    "Text": dht.string,
    "Author": dht.string,
    "Created": dht.Instant,
    "Resolved": dht.bool_,
}

ENV_PERSIST_PATH = "DEEPHAVEN_ANNOTATIONS_PATH"


F = TypeVar("F", bound=Callable[..., Any])


def _in_store_context(method: F) -> F:
    """Run a store method in the store's execution context, so it works from any thread."""

    @functools.wraps(method)
    def wrapper(self: "AnnotationStore", *args: Any, **kwargs: Any) -> Any:
        with self._exec_ctx:
            return method(self, *args, **kwargs)

    return wrapper  # type: ignore[return-value]


def _validate_identifier(name: str, what: str) -> None:
    if not isinstance(name, str) or not name.isidentifier():
        raise ValueError(f"{what} must be a valid column name, got {name!r}")


def key_formula(key_cols: Sequence[str]) -> str:
    """Return the Deephaven formula that builds an annotation key from key columns.

    The key is the string value of each key column joined with ``KEY_SEPARATOR``.
    It is always computed by the engine, so keys computed for a selection match the
    keys computed for the live table exactly, regardless of column types.

    Args:
        key_cols: The columns that identify a row.

    Returns:
        A formula expression (without an assignment).
    """
    if not key_cols:
        raise ValueError("At least one key column is required")
    for col in key_cols:
        _validate_identifier(col, "Key column")
    parts = [f"java.util.Objects.toString({c}, `null`)" for c in key_cols]
    return f" + `{KEY_SEPARATOR}` + ".join(parts)


def compute_keys(table: Table, key_cols: Sequence[str]) -> list[str]:
    """Compute the annotation key for every row of ``table``.

    Args:
        table: A table containing the key columns. Ticking tables are snapshotted.
        key_cols: The columns that identify a row.

    Returns:
        The keys, in row order, without duplicates.
    """
    t = table.snapshot() if table.is_refreshing else table
    keyed = t.view([f"{KEY_COLUMN} = {key_formula(key_cols)}"])
    keys: list[str] = []
    for row in keyed.iter_dict():
        key = row[KEY_COLUMN]
        if key not in keys:
            keys.append(key)
    return keys


def _filter_in(table: Table, column: str, values: Iterable[str]) -> Table:
    # where_in against a literal table avoids quoting user-provided strings in a formula.
    values = list(values)
    return table.where_in(new_table([string_col(column, values)]), column)


def current_user() -> str | None:
    """Return the effective user on Deephaven Enterprise, or None on Community."""
    try:
        from deephaven_enterprise import auth_context  # type: ignore[import-not-found]

        return auth_context.get_effective_user()
    except (ImportError, ModuleNotFoundError):
        return None


def _to_datetime(nanos: int | None) -> datetime | None:
    if nanos is None:
        return None
    return datetime.fromtimestamp(nanos / 1e9, tz=timezone.utc)


class AnnotationStore:
    """A shared, ticking store of annotations.

    Annotations live in a keyed input table, so every client that displays
    :attr:`table` (or a view built on it) sees notes appear, change and disappear live.
    The input table can also be edited directly from the grid.

    Args:
        persist_path: Optional path of a JSON Lines file. Existing annotations are
            loaded from it, and the file is rewritten whenever the store changes.
    """

    def __init__(self, persist_path: str | None = None):
        self._table = input_table(SCHEMA, key_cols="Id")
        self._persist_path = persist_path
        self._save_lock = threading.Lock()
        self._save_timer: threading.Timer | None = None
        self._listener = None
        # Saves, and calls from other threads (such as alert callbacks), need the
        # creator's execution context.
        self._exec_ctx = get_exec_ctx()
        if persist_path:
            if os.path.exists(persist_path):
                self._load(persist_path)
            self._listener = listen(self._table, self._on_change)

    @property
    def table(self) -> Table:
        """The ticking table of every annotation."""
        return self._table

    @property
    def persist_path(self) -> str | None:
        """The JSON Lines file the store persists to, if any."""
        return self._persist_path

    @_in_store_context
    def add(
        self,
        topic: str,
        keys: str | Sequence[str],
        text: str,
        column: str | None = None,
        author: str | None = None,
    ) -> list[str]:
        """Add a note to one or more rows (or cells) of a topic.

        Args:
            topic: The logical table the note belongs to, for example ``"positions"``.
            keys: One annotation key, or a list of keys to add the same note to many rows.
            text: The note text.
            column: The column the note is pinned to, or None for the whole row.
            author: Who wrote the note. Defaults to the current user, if known.

        Returns:
            The ids of the new annotations.
        """
        if not text or not text.strip():
            raise ValueError("Annotation text must not be empty")
        key_list = [keys] if isinstance(keys, str) else list(keys)
        if not key_list:
            return []
        if column is not None:
            _validate_identifier(column, "Annotation column")
        ids = [uuid.uuid4().hex for _ in key_list]
        now = datetime.now(timezone.utc)
        author = author if author else current_user()
        self._upsert(
            [
                {
                    "Id": ann_id,
                    "Topic": topic,
                    "Key": key,
                    "Column": column,
                    "Text": text.strip(),
                    "Author": author,
                    "Created": now,
                    "Resolved": False,
                }
                for ann_id, key in zip(ids, key_list)
            ]
        )
        return ids

    @_in_store_context
    def resolve(self, ids: str | Sequence[str], resolved: bool = True) -> None:
        """Mark annotations as resolved (or reopen them with ``resolved=False``)."""
        rows = self.get(ids)
        for row in rows:
            row["Resolved"] = resolved
        self._upsert(rows)

    @_in_store_context
    def edit(self, ann_id: str, text: str) -> None:
        """Replace the text of an annotation."""
        if not text or not text.strip():
            raise ValueError("Annotation text must not be empty")
        rows = self.get(ann_id)
        if not rows:
            raise KeyError(ann_id)
        rows[0]["Text"] = text.strip()
        self._upsert(rows)

    @_in_store_context
    def delete(self, ids: str | Sequence[str]) -> None:
        """Delete annotations."""
        id_list = [ids] if isinstance(ids, str) else list(ids)
        if id_list:
            self._table.delete(new_table([string_col("Id", id_list)]))

    @_in_store_context
    def get(self, ids: str | Sequence[str]) -> list[dict[str, Any]]:
        """Return the current values of the given annotations."""
        id_list = [ids] if isinstance(ids, str) else list(ids)
        if not id_list:
            return []
        return self.rows(_filter_in(self._table, "Id", id_list))

    @_in_store_context
    def ids_for(
        self, topic: str, keys: Sequence[str], include_resolved: bool = False
    ) -> list[str]:
        """Return the ids of the annotations on the given keys of a topic."""
        t = _filter_in(self.for_topic(topic, include_resolved), "Key", keys)
        return [row["Id"] for row in t.snapshot().view(["Id"]).iter_dict()]

    def for_topic(self, topic: str, include_resolved: bool = False) -> Table:
        """The ticking annotations of a topic."""
        t = _filter_in(self._table, "Topic", [topic])
        return t if include_resolved else t.where("!Resolved")

    def summary(self, topic: str) -> Table:
        """A ticking per-key summary of the open annotations of a topic.

        Columns are ``Key``, ``Notes`` (count), ``LatestNote``, ``LatestAuthor``, plus
        internal columns listing which cells have notes and whether the row has a note.
        """
        return (
            self.for_topic(topic)
            .agg_by(
                [
                    agg.count_(NOTES_COLUMN),
                    agg.sorted_last(
                        "Created", [f"{LATEST_COLUMN}=Text", "LatestAuthor=Author"]
                    ),
                    agg.group(["__AnnColVec=Column"]),
                ],
                by=["Key"],
            )
            .update_view(
                [
                    f"{COLS_COLUMN} = `, ` + java.util.Arrays.toString(__AnnColVec.toArray())"
                    ".replace(`[`, ``).replace(`]`, ``) + `, `",
                    f"{ROW_FLAG_COLUMN} = {COLS_COLUMN}.contains(`, null, `)",
                ]
            )
            .drop_columns("__AnnColVec")
        )

    def annotate(self, table: Table, key_cols: Sequence[str], topic: str) -> Table:
        """Join the open annotations of ``topic`` onto ``table``.

        Adds ``Notes`` and ``LatestNote`` columns, plus hidden internal columns used
        for highlighting. Notes follow their row as it moves or updates.
        """
        key_cols = list(key_cols)
        existing = set(table.column_names)
        for col in key_cols:
            if col not in existing:
                raise ValueError(f"Key column {col!r} is not in the table")
        for col in (NOTES_COLUMN, LATEST_COLUMN, *INTERNAL_COLUMNS):
            if col in existing:
                raise ValueError(f"Table already has a column named {col!r}")
        keyed = table.update_view([f"{KEY_COLUMN} = {key_formula(key_cols)}"])
        return keyed.natural_join(
            self.summary(topic),
            on=[f"{KEY_COLUMN}=Key"],
            joins=[NOTES_COLUMN, LATEST_COLUMN, COLS_COLUMN, ROW_FLAG_COLUMN],
        )

    @staticmethod
    def rows(table: Table) -> list[dict[str, Any]]:
        """Read annotation rows, with ``Created`` as a timezone-aware datetime."""
        t = table.snapshot() if table.is_refreshing else table
        t = t.update_view(["__CreatedNanos = epochNanos(Created)"]).drop_columns(
            "Created"
        )
        result = []
        for row in t.iter_dict():
            row = dict(row)
            row["Created"] = _to_datetime(row.pop("__CreatedNanos"))
            row["Resolved"] = bool(row["Resolved"])
            result.append(row)
        return result

    def close(self) -> None:
        """Stop persisting, flushing any pending save."""
        if self._listener is not None:
            self._listener.stop()
            self._listener = None
            with self._save_lock:
                if self._save_timer is not None:
                    self._save_timer.cancel()
                    self._save_timer = None
            self._save()

    def _upsert(self, rows: list[dict[str, Any]]) -> None:
        if not rows:
            return
        self._table.add(
            new_table(
                [
                    string_col("Id", [r["Id"] for r in rows]),
                    string_col("Topic", [r["Topic"] for r in rows]),
                    string_col("Key", [r["Key"] for r in rows]),
                    string_col("Column", [r["Column"] for r in rows]),
                    string_col("Text", [r["Text"] for r in rows]),
                    string_col("Author", [r["Author"] for r in rows]),
                    datetime_col("Created", [r["Created"] for r in rows]),
                    bool_col("Resolved", [bool(r["Resolved"]) for r in rows]),
                ]
            )
        )

    def _on_change(self, update: Any, is_replay: bool) -> None:
        # Runs on the update graph thread: only schedule the (debounced) save here.
        with self._save_lock:
            if self._save_timer is not None:
                self._save_timer.cancel()
            self._save_timer = threading.Timer(0.5, self._save)
            self._save_timer.daemon = True
            self._save_timer.start()

    def _save(self) -> None:
        path = self._persist_path
        if not path:
            return
        try:
            with self._exec_ctx:
                rows = self.rows(self._table)
            tmp = f"{path}.tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                for row in rows:
                    created = row["Created"]
                    row["Created"] = created.isoformat() if created else None
                    f.write(json.dumps(row) + "\n")
            os.replace(tmp, path)
        except Exception:  # noqa: BLE001 - persistence must never break the store
            logger.exception("Failed to persist annotations to %s", path)

    def _load(self, path: str) -> None:
        rows = []
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                row = json.loads(line)
                created = row.get("Created")
                row["Created"] = (
                    datetime.fromisoformat(created)
                    if created
                    else datetime.now(timezone.utc)
                )
                rows.append({col: row.get(col) for col in SCHEMA})
        self._upsert(rows)


_default_store: AnnotationStore | None = None
_default_lock = threading.Lock()


def default_store() -> AnnotationStore:
    """Return the process-wide shared store, creating it on first use.

    If the ``DEEPHAVEN_ANNOTATIONS_PATH`` environment variable is set, the default
    store persists to that file.
    """
    global _default_store
    with _default_lock:
        if _default_store is None:
            _default_store = AnnotationStore(os.environ.get(ENV_PERSIST_PATH) or None)
        return _default_store


def set_default_store(store: AnnotationStore) -> None:
    """Replace the process-wide shared store, for example with a persistent one."""
    global _default_store
    with _default_lock:
        _default_store = store
