import os
import tempfile
import time
import unittest

from deephaven import empty_table, new_table
from deephaven.column import double_col, string_col
from deephaven.constants import NULL_LONG

from deephaven.annotations import AnnotationStore, compute_keys, key_formula


def _wait_for(predicate, timeout=10.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.05)
    return predicate()


class KeyTestCase(unittest.TestCase):
    def test_key_formula_rejects_bad_columns(self):
        with self.assertRaises(ValueError):
            key_formula([])
        with self.assertRaises(ValueError):
            key_formula(["Sym; drop"])

    def test_compute_keys_matches_annotated_view_and_dedupes(self):
        t = new_table(
            [
                string_col("Sym", ["A", "B", "A", None]),
                double_col("Px", [1.5, 2.0, 1.5, 3.0]),
            ]
        )
        self.assertEqual(
            compute_keys(t, ["Sym", "Px"]),
            ["A | 1.5", "B | 2.0", "null | 3.0"],
        )


class AnnotationStoreTestCase(unittest.TestCase):
    def setUp(self):
        self.store = AnnotationStore()
        self.table = new_table(
            [string_col("Sym", ["A", "B", "C"]), double_col("Px", [1.0, 2.0, 3.0])]
        )

    def _annotated_rows(self):
        view = self.store.annotate(self.table, ["Sym"], "prices")
        return {
            row["Sym"]: row
            for row in view.snapshot()
            .view(["Sym", "Notes", "LatestNote", "__AnnRow", "__AnnCols"])
            .iter_dict()
        }

    def test_row_and_cell_notes_join_onto_rows(self):
        self.store.add("prices", "A", "row note", author="alice")
        self.store.add("prices", ["A", "B"], "px note", column="Px", author="bob")
        self.store.add("other", "C", "different topic")

        rows = self._annotated_rows()
        self.assertEqual(rows["A"]["Notes"], 2)
        self.assertTrue(rows["A"]["__AnnRow"])
        self.assertIn(", Px, ", rows["A"]["__AnnCols"])
        self.assertEqual(rows["B"]["Notes"], 1)
        self.assertFalse(rows["B"]["__AnnRow"])
        self.assertEqual(rows["B"]["LatestNote"], "px note")
        self.assertEqual(rows["C"]["Notes"], NULL_LONG)

    def test_resolve_reopen_and_delete(self):
        (ann_id,) = self.store.add("prices", "A", "watch this")
        self.store.resolve(ann_id)
        self.assertEqual(self._annotated_rows()["A"]["Notes"], NULL_LONG)
        self.assertTrue(self.store.get(ann_id)[0]["Resolved"])

        self.store.resolve(ann_id, resolved=False)
        self.assertEqual(self._annotated_rows()["A"]["Notes"], 1)
        self.assertEqual(self.store.ids_for("prices", ["A"]), [ann_id])

        self.store.delete(ann_id)
        self.assertEqual(self.store.get(ann_id), [])

    def test_annotate_rejects_conflicting_columns(self):
        with self.assertRaises(ValueError):
            self.store.annotate(empty_table(1).update(["Notes = 1"]), ["Notes"], "t")
        with self.assertRaises(ValueError):
            self.store.annotate(self.table, ["Missing"], "t")

    def test_store_works_from_other_threads(self):
        import threading

        errors = []

        def worker():
            try:
                (ann_id,) = self.store.add("prices", "A", "from a thread")
                self.store.resolve(ann_id)
            except Exception as e:  # noqa: BLE001
                errors.append(e)

        thread = threading.Thread(target=worker)
        thread.start()
        thread.join()
        self.assertEqual(errors, [])
        self.assertEqual(len(self.store.ids_for("prices", ["A"], True)), 1)

    def test_empty_text_is_rejected(self):
        with self.assertRaises(ValueError):
            self.store.add("prices", "A", "   ")


class PersistenceTestCase(unittest.TestCase):
    def test_store_round_trips_through_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "notes.jsonl")
            store = AnnotationStore(path)
            (ann_id,) = store.add("prices", "A", "persist me", column="Px")
            store.resolve(ann_id)
            self.assertTrue(_wait_for(lambda: os.path.exists(path)))
            store.close()

            loaded = AnnotationStore(path)
            try:
                (row,) = loaded.get(ann_id)
                self.assertEqual(row["Text"], "persist me")
                self.assertEqual(row["Column"], "Px")
                self.assertTrue(row["Resolved"])
                self.assertIsNotNone(row["Created"].tzinfo)
            finally:
                loaded.close()


if __name__ == "__main__":
    unittest.main()
