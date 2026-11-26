import time
import unittest

from deephaven.query_graph import LineageState, NamedTable, describe


def _row(entry_id, usage, interval=1_000_000_000, added=0, description="op()"):
    return {
        "EntryId": entry_id,
        "EntryDescription": description,
        "UsageNanos": usage,
        "RowsAdded": added,
        "InvocationCount": 1,
        "IntervalNanos": interval,
    }


class DescribeTestCase(unittest.TestCase):
    def test_describe(self):
        self.assertEqual(describe("where([X % 2 == 0])"), ("where", "X % 2 == 0"))
        self.assertEqual(
            describe(
                "by(NORMAL:[ColumnAggregation{spec=AggSpecSum{}, pair=ColumnName(X)}], [Sym])"
            ),
            ("aggBy", "by Sym"),
        )
        self.assertEqual(
            describe("leftTable: naturalJoin([Sym], [Last=X])"),
            ("naturalJoin", "[Sym], [Last=X]"),
        )
        self.assertEqual(
            describe("TimeTable(null,100000000)"), ("TimeTable", "null,100000000")
        )
        self.assertEqual(
            describe("Aggregated Small Updates"), ("Aggregated Small Updates", "")
        )


class LineageStateTestCase(unittest.TestCase):
    def setUp(self):
        self.state = LineageState(history_size=3)
        # 3 (source) -> 4 -> 6 ; 4 -> 8 ; 99 unrelated
        self.state.record_ancestors(
            [
                (4, "Update([X])", [3], "DEFAULT"),
                (6, "where([X > 1])", [4], "DEFAULT"),
                (8, "where([X > 2])", [4], "DEFAULT"),
                (99, "Update([Y])", [], "DEFAULT"),
            ]
        )

    def test_named_mode_is_the_ancestor_closure_of_named_tables(self):
        graph = self.state.build_graph(
            [NamedTable("w", (6,), size=5, refreshing=True, ticked=True)]
        )
        self.assertEqual({n["id"] for n in graph["nodes"]}, {"3", "4", "6"})
        self.assertEqual(
            {(e["source"], e["target"]) for e in graph["edges"]},
            {("3", "4"), ("4", "6")},
        )
        node = {n["id"]: n for n in graph["nodes"]}
        self.assertEqual(node["6"]["names"], ["w"])
        self.assertTrue(node["6"]["ticked"])
        self.assertEqual(node["6"]["size"], 5)
        self.assertEqual(node["3"]["kind"], "unknown")
        self.assertEqual(node["4"]["kind"], "op")

    def test_all_mode_includes_every_entry(self):
        graph = self.state.build_graph([], mode="all")
        self.assertEqual({n["id"] for n in graph["nodes"]}, {"3", "4", "6", "8", "99"})
        with self.assertRaises(ValueError):
            self.state.build_graph([], mode="some")

    def test_tables_without_entries_are_standalone_nodes(self):
        graph = self.state.build_graph(
            [NamedTable("static", (), size=3, refreshing=False)]
        )
        (node,) = graph["nodes"]
        self.assertEqual((node["id"], node["kind"]), ("table:static", "table"))

    def test_intervals_drive_stats_history_and_idle(self):
        self.state.record_interval(
            1,
            [
                _row(3, 100_000_000, description="TimeTable(null,1)"),
                _row(4, 250_000_000, added=10),
                {
                    **_row(None, 50_000_000),
                    "EntryDescription": "Aggregated Small Updates",
                },
            ],
        )
        self.state.record_interval(2, [_row(4, 500_000_000, added=20)])
        # A late duplicate of the latest interval merges instead of adding history.
        self.state.record_interval(2, [_row(6, 100_000_000)])
        self.state.record_interval(1, [_row(4, 999_000_000)])  # stale, ignored

        graph = self.state.build_graph([NamedTable("w", (6,), size=5, refreshing=True)])
        node = {n["id"]: n for n in graph["nodes"]}
        self.assertEqual(node["4"]["usage"], 0.5)
        self.assertEqual(node["4"]["rowsPerSecond"], 20.0)
        self.assertEqual(node["4"]["history"], [0.25, 0.5])
        self.assertTrue(node["3"]["idle"])
        self.assertEqual(node["3"]["kind"], "source")
        self.assertEqual(node["3"]["history"], [0.1, 0.0])
        self.assertFalse(node["6"]["idle"])
        self.assertAlmostEqual(graph["totalUsage"], 0.6)
        self.assertEqual(graph["smallUpdatesUsage"], 0.0)


class CollectorTestCase(unittest.TestCase):
    def test_lineage_and_stats_from_engine(self):
        from deephaven import agg, time_table
        from deephaven.query_graph import query_graph

        graph = query_graph(tables={})  # starts the collector before the tables exist
        ticks = time_table("PT0.05S").update(["X = i", "Sym = i % 2 == 0 ? `A` : `B`"])
        evens = ticks.where("X % 2 == 0")
        sums = evens.agg_by([agg.sum_("X")], by=["Sym"])
        graph.tables = {"ticks": ticks, "sums": sums}

        def ready():
            snap = graph.snapshot()
            names = {n: node for node in snap["nodes"] for n in node["names"]}
            return snap, names

        deadline = time.time() + 20
        snap, names = ready()
        while time.time() < deadline and not (
            {"ticks", "sums"} <= names.keys()
            and len(snap["edges"]) >= 2
            and not names["sums"]["idle"]
        ):
            time.sleep(0.25)
            snap, names = ready()

        self.assertIn("sums", names)
        self.assertEqual(names["sums"]["label"], "aggBy")
        labels = {n["label"] for n in snap["nodes"]}
        self.assertTrue({"Update", "where", "aggBy"} <= labels, labels)
        self.assertGreaterEqual(len(snap["edges"]), 2)
        self.assertFalse(names["sums"]["idle"])
        self.assertEqual(snap["config"]["minimumUpdateLogDurationNanos"], 0)
        self.assertEqual(snap["missingLineage"], [])


if __name__ == "__main__":
    unittest.main()
