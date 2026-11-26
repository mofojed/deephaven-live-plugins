"""deephaven.ui components for viewing and editing annotations."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable, Optional, Sequence, cast

from deephaven import ui
from deephaven.table import Table

from ._store import (
    COLS_COLUMN,
    INTERNAL_COLUMNS,
    KEY_COLUMN,
    LATEST_COLUMN,
    NOTES_COLUMN,
    ROW_FLAG_COLUMN,
    AnnotationStore,
    _filter_in,
    compute_keys,
    current_user,
    default_store,
)

ROW_COLOR = "yellow-200"
CELL_COLOR = "yellow-500"
MAX_LISTED_NOTES = 200


def _icon(name: str) -> ui.Element:
    # IconTypes is a very large Literal; take a plain string for our known icon names.
    return ui.icon(cast(Any, name))


def _format_time(nanos: Any) -> str:
    try:
        ts = datetime.fromtimestamp(int(nanos) / 1e9, tz=timezone.utc)
    except (TypeError, ValueError):
        return ""
    return ts.strftime("%Y-%m-%d %H:%M:%S UTC")


def _records(data: Any, is_sentinel: bool) -> list[dict[str, Any]]:
    if is_sentinel or data is None:
        return []
    return data.to_dict(orient="records")


def _note_card(
    note: dict[str, Any],
    store: AnnotationStore,
    on_focus: Callable[[str], None] | None = None,
) -> ui.Element:
    ann_id = note["Id"]
    resolved = bool(note.get("Resolved"))
    target = note.get("Key") or ""
    if note.get("Column"):
        target = f"{target} · {note['Column']}"
    actions = [
        ui.action_button(
            _icon("vsIssueReopened" if resolved else "vsPass"),
            ui.text("Reopen" if resolved else "Resolve"),
            is_quiet=True,
            on_press=lambda _: store.resolve(ann_id, not resolved),
        ),
        ui.action_button(
            _icon("vsTrash"),
            ui.text("Delete"),
            is_quiet=True,
            on_press=lambda _: store.delete(ann_id),
        ),
    ]
    if on_focus is not None:
        actions.insert(
            0,
            ui.action_button(
                _icon("vsFilter"),
                ui.text("Row"),
                is_quiet=True,
                on_press=lambda _: on_focus(note.get("Key") or ""),
            ),
        )
    return ui.view(
        ui.flex(
            ui.flex(
                ui.text(note.get("Author") or "anonymous"),
                ui.text(_format_time(note.get("CreatedNanos"))),
                justify_content="space-between",
                gap="size-100",
            ),
            ui.text(target, UNSAFE_style={"opacity": 0.7, "fontSize": "0.85em"}),
            ui.text(
                note.get("Text") or "",
                UNSAFE_style={
                    "whiteSpace": "pre-wrap",
                    "textDecoration": "line-through" if resolved else None,
                },
            ),
            ui.flex(*actions, gap="size-50", wrap="wrap"),
            direction="column",
            gap="size-50",
        ),
        key=ann_id,
        padding="size-100",
        border_width="thin",
        border_color="gray-300",
        border_radius="medium",
        background_color="gray-100" if resolved else "gray-75",
    )


@ui.component
def _notes_list(
    store: AnnotationStore,
    notes: Table,
    on_focus: Callable[[str], None] | None = None,
) -> ui.Element:
    rows = cast("list[dict[str, Any]]", ui.use_table_data(notes, transform=_records))
    if not rows:
        return ui.text("No notes yet.", UNSAFE_style={"opacity": 0.7})
    return ui.flex(
        *[_note_card(note, store, on_focus) for note in rows],
        direction="column",
        gap="size-100",
        flex="none",
    )


def _list_view(notes: Table) -> Table:
    return (
        notes.sort_descending("Created")
        .head(MAX_LISTED_NOTES)
        .update_view(["CreatedNanos = epochNanos(Created)"])
        .drop_columns("Created")
    )


@ui.component
def annotated(
    table: Table,
    key_cols: str | Sequence[str],
    topic: str = "default",
    store: AnnotationStore | None = None,
    author: str | None = None,
    show_notes: bool = True,
) -> ui.Element:
    """Display a live table with collaborative notes pinned to its rows and cells.

    Right-click a row to add a note to the row (or every selected row) or to a single
    cell. Annotated rows and cells are highlighted, and ``Notes`` / ``LatestNote``
    columns follow each row as it moves or updates. Notes are shared: everyone
    looking at the same topic sees them appear live.

    Args:
        table: The table to annotate. May be ticking.
        key_cols: The column(s) that identify a row, for example ``"Sym"``.
        topic: The name notes are stored under. Use the same topic in several views
            to share their notes.
        store: The store to use. Defaults to the process-wide shared store.
        author: The default author name for new notes. Defaults to the current user.
        show_notes: Whether to show the notes side panel.

    Returns:
        The annotated table element.
    """
    keys = [key_cols] if isinstance(key_cols, str) else list(key_cols)
    store = store if store is not None else default_store()

    view = ui.use_memo(
        lambda: store.annotate(table, keys, topic).move_columns_up([NOTES_COLUMN]),
        [table, tuple(keys), topic, store],
    )
    draft, set_draft = ui.use_state(cast(Optional[dict], None))
    focus, set_focus = ui.use_state(cast(Optional[list], None))
    name, set_name = ui.use_state(lambda: author or current_user() or "")
    show_resolved, set_show_resolved = ui.use_state(False)

    def row_keys(data: dict[str, Any]) -> list[str]:
        # always_fetch_columns maps column name -> cell info ({"value", "text", ...}).
        clicked = (data.get("always_fetch_columns") or {}).get(KEY_COLUMN)
        if isinstance(clicked, dict):
            clicked = clicked.get("value")
        try:
            selected = data["selected_rows"]
            if selected.size > 1 and all(c in selected.column_names for c in keys):
                selected_keys = compute_keys(selected, keys)
                if clicked is None or clicked in selected_keys:
                    return selected_keys
        except Exception:  # noqa: BLE001 - fall back to the clicked row
            pass
        return [clicked] if clicked is not None else []

    def start_draft(data: dict[str, Any], column: str | None) -> None:
        targets = row_keys(data)
        if targets:
            set_draft({"keys": targets, "column": column})

    def resolve_row(data: dict[str, Any]) -> None:
        ids = store.ids_for(topic, row_keys(data))
        store.resolve(ids)
        ui.toast(f"Resolved {len(ids)} note(s)", timeout=5000)

    def menu(data: Any) -> Any:
        if data.get("is_column_header"):
            return None
        column = data.get("column_name")
        items: list[dict[str, Any]] = [
            {
                "title": "Add note to row…",
                "icon": "vsComment",
                "action": lambda d: start_draft(d, None),
            }
        ]
        if column and column not in (NOTES_COLUMN, LATEST_COLUMN, *INTERNAL_COLUMNS):
            items.append(
                {
                    "title": f"Add note to {column} cell…",
                    "icon": "vsCommentDiscussion",
                    "action": lambda d: start_draft(d, column),
                }
            )
        items.append(
            {
                "title": "Show notes for row",
                "icon": "vsFilter",
                "action": lambda d: set_focus(row_keys(d) or None),
            }
        )
        items.append(
            {"title": "Resolve notes on row", "icon": "vsPass", "action": resolve_row}
        )
        return items

    def save(values: dict[str, Any]) -> None:
        text = (values.get("text") or "").strip()
        if not text or draft is None:
            return
        try:
            store.add(
                topic, draft["keys"], text, column=draft["column"], author=name or None
            )
        except Exception as e:  # noqa: BLE001 - surface failures to the user
            ui.toast(f"Could not add note: {e}", variant="negative", timeout=5000)
            return
        set_draft(None)
        ui.toast("Note added", variant="positive", timeout=5000)

    formats = [
        ui.TableFormat(
            if_=f"!isNull({ROW_FLAG_COLUMN}) && {ROW_FLAG_COLUMN}",
            background_color=ROW_COLOR,
        )
    ]
    formats.extend(
        ui.TableFormat(
            cols=col,
            if_=f"!isNull({COLS_COLUMN}) && {COLS_COLUMN}.contains(`, {col}, `)",
            background_color=CELL_COLOR,
        )
        for col in view.column_names
        if col not in (NOTES_COLUMN, LATEST_COLUMN, *INTERNAL_COLUMNS)
    )

    grid = ui.table(
        view,
        format_=formats,
        context_menu=menu,
        always_fetch_columns=[KEY_COLUMN],
        hidden_columns=list(INTERNAL_COLUMNS),
    )
    if not show_notes:
        return grid

    def make_notes_view() -> Table:
        notes = store.for_topic(topic, include_resolved=show_resolved)
        if focus:
            notes = _filter_in(notes, "Key", focus)
        return _list_view(notes)

    notes_view = ui.use_memo(
        make_notes_view, [store, topic, show_resolved, tuple(focus or ())]
    )

    composer = None
    if draft is not None:
        count = len(draft["keys"])
        target = draft["keys"][0] if count == 1 else f"{count} rows"
        if draft["column"]:
            target = f"{target} · {draft['column']}"
        composer = ui.form(
            ui.heading(f"New note on {target}", level=5, margin=0),
            ui.text_area(
                label="Note",
                name="text",
                auto_focus=True,
                width="100%",
                is_required=True,
            ),
            ui.text_field(label="Your name", value=name, on_change=set_name),
            ui.button_group(
                ui.button("Save", type="submit", variant="accent"),
                ui.button(
                    "Cancel", variant="secondary", on_press=lambda _: set_draft(None)
                ),
            ),
            on_submit=save,
        )

    header = ui.flex(
        ui.heading("Notes", level=4, margin=0),
        ui.switch("Resolved", is_selected=show_resolved, on_change=set_show_resolved),
        justify_content="space-between",
        align_items="center",
        flex="none",
    )
    focus_chip = None
    if focus:
        focus_chip = ui.flex(
            ui.text(f"Row: {', '.join(focus)}"),
            ui.action_button(
                _icon("vsClose"),
                aria_label="Show all notes",
                is_quiet=True,
                on_press=lambda _: set_focus(None),
            ),
            align_items="center",
            gap="size-50",
            flex="none",
        )

    side = ui.flex(
        composer,
        header,
        focus_chip,
        ui.view(
            _notes_list(store, notes_view, on_focus=lambda k: set_focus([k])),
            overflow="auto",
            flex_grow=1,
        ),
        direction="column",
        gap="size-100",
        width="size-4600",
        flex="none",
        height="100%",
    )
    return ui.flex(
        ui.view(grid, flex="auto", min_width=0),
        side,
        direction="row",
        gap="size-150",
        height="100%",
    )


@ui.component
def annotations_panel(
    store: AnnotationStore | None = None,
    topic: str | None = None,
    include_resolved: bool = True,
) -> ui.Element:
    """A live list of annotations as cards, newest first.

    Args:
        store: The store to show. Defaults to the process-wide shared store.
        topic: Only show notes from this topic. Defaults to every topic.
        include_resolved: Whether to show resolved notes.

    Returns:
        The panel element.
    """
    store = store if store is not None else default_store()

    def make_notes_view() -> Table:
        if topic is None:
            notes = store.table if include_resolved else store.table.where("!Resolved")
        else:
            notes = store.for_topic(topic, include_resolved)
        return _list_view(notes)

    notes_view = ui.use_memo(make_notes_view, [store, topic, include_resolved])
    return ui.view(_notes_list(store, notes_view), overflow="auto", height="100%")
