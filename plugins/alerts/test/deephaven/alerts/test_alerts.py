import time
import unittest
from datetime import timedelta

from deephaven import dtypes as dht, input_table, new_table
from deephaven.column import double_col, string_col

from deephaven.alerts import Alert, AlertManager, Webhook, literal, parse_duration


def _wait_for(predicate, timeout=10.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.05)
    return predicate()


class DurationAndLiteralTestCase(unittest.TestCase):
    def test_parse_duration(self):
        self.assertIsNone(parse_duration(None))
        self.assertEqual(parse_duration(5), 5.0)
        self.assertEqual(parse_duration("500ms"), 0.5)
        self.assertEqual(parse_duration("5m"), 300.0)
        self.assertEqual(parse_duration("PT1H30M"), 5400.0)
        self.assertEqual(parse_duration(timedelta(minutes=2)), 120.0)
        with self.assertRaises(ValueError):
            parse_duration("soon")
        with self.assertRaises(ValueError):
            parse_duration(-1)

    def test_literal(self):
        self.assertEqual(literal(True), "true")
        self.assertEqual(literal(3), "3")
        self.assertEqual(literal(1.5), "1.5")
        self.assertEqual(literal("AAPL"), "`AAPL`")
        self.assertIsNone(literal("bad`quote"))
        self.assertIsNone(literal(float("nan")))


class WebhookTestCase(unittest.TestCase):
    def test_payload_formats(self):
        from datetime import datetime, timezone

        alert = Alert(
            rule="r",
            key="A",
            severity="critical",
            message="boom",
            timestamp=datetime(2024, 1, 1, tzinfo=timezone.utc),
        )
        self.assertIn("*r* boom", Webhook("http://x", "slack").payload(alert)["text"])
        self.assertIn("**r** boom", Webhook("http://x", "teams").payload(alert)["text"])
        self.assertEqual(Webhook("http://x", "json").payload(alert)["key"], "A")
        with self.assertRaises(ValueError):
            Webhook("http://x", "xml")


class RuleTestCase(unittest.TestCase):
    def setUp(self):
        self.manager = AlertManager()
        self.source = input_table(
            {"Sym": dht.string, "Price": dht.double}, key_cols="Sym"
        )
        self.alerts = []

    def tearDown(self):
        self.manager.close()

    def tick(self, sym, price):
        self.source.add(
            new_table([string_col("Sym", [sym]), double_col("Price", [price])])
        )

    def add_rule(self, **kwargs):
        kwargs.setdefault("cooldown", None)
        return self.manager.add_rule(
            self.source,
            "Price > 100",
            name="high",
            by="Sym",
            notify=self.alerts.append,
            message="{Sym} at {Price}",
            **kwargs,
        )

    def settle(self, rule, fired):
        self.assertTrue(_wait_for(lambda: rule.fired == fired), f"fired={rule.fired}")
        self.assertTrue(_wait_for(lambda: len(self.alerts) == fired))

    def test_fires_when_key_enters_condition_only(self):
        rule = self.add_rule()
        self.tick("A", 50)
        self.tick("A", 150)
        self.settle(rule, 1)
        self.assertEqual(self.alerts[0].key, "A")
        self.assertEqual(self.alerts[0].message, "A at 150.0")

        self.tick("A", 160)  # still matching: no new alert
        self.tick("B", 200)
        self.settle(rule, 2)
        self.tick("A", 50)
        self.tick("A", 150)
        self.settle(rule, 3)
        self.assertEqual([a.key for a in self.alerts], ["A", "B", "A"])

    def test_cooldown_suppresses_refire(self):
        rule = self.add_rule(cooldown="1h")
        self.tick("A", 150)
        self.tick("A", 50)
        self.tick("A", 150)
        self.settle(rule, 1)
        self.assertTrue(_wait_for(lambda: rule.suppressed == 1))

    def test_reset_hysteresis(self):
        rule = self.add_rule(reset="Price < 90")
        self.tick("A", 150)
        self.tick("A", 95)
        self.tick("A", 150)  # not re-armed yet
        self.settle(rule, 1)
        self.tick("A", 80)  # re-arms
        self.tick("A", 150)
        self.settle(rule, 2)

    def test_hold_requires_condition_to_persist(self):
        rule = self.add_rule(hold=0.5)
        self.tick("A", 150)
        self.tick("A", 50)  # exits before the hold elapses
        self.tick("B", 150)
        self.assertEqual(rule.fired, 0)
        self.settle(rule, 1)
        self.assertEqual(self.alerts[0].key, "B")

    def test_fire_on_start(self):
        self.tick("A", 150)
        quiet = self.add_rule()
        time.sleep(0.3)
        self.assertEqual(quiet.fired, 0)
        loud = self.add_rule(fire_on_start=True)
        self.settle(loud, 1)

    def test_rules_and_history_tables(self):
        rule = self.add_rule()
        self.tick("A", 150)
        self.settle(rule, 1)

        def fired_count():
            rows = list(
                self.manager.rules_table.snapshot().view(["Rule", "Fired"]).iter_dict()
            )
            return rows[0]["Fired"] if rows else None

        self.assertTrue(_wait_for(lambda: fired_count() == 1))
        self.assertTrue(_wait_for(lambda: self.manager.history.size == 1))
        (row,) = (
            self.manager.history.snapshot().view(["Rule", "Key", "Message"]).iter_dict()
        )
        self.assertEqual(row, {"Rule": "high", "Key": "A", "Message": "A at 150.0"})

        self.manager.set_enabled("high", False)
        self.tick("A", 50)
        self.tick("A", 150)
        time.sleep(0.3)
        self.assertEqual(rule.fired, 1)

        self.assertTrue(self.manager.remove("high"))
        self.assertTrue(_wait_for(lambda: self.manager.rules_table.size == 0))

    def test_callbacks_can_work_with_tables(self):
        sizes = []
        rule = self.manager.add_rule(
            self.source,
            "Price > 100",
            name="tables",
            by="Sym",
            cooldown=None,
            notify=lambda alert: sizes.append(
                new_table([string_col("Key", [alert.key])]).where("Key == `A`").size
            ),
        )
        self.tick("A", 150)
        self.assertTrue(_wait_for(lambda: rule.fired == 1))
        self.assertTrue(_wait_for(lambda: sizes == [1]), sizes)

    def test_invalid_rules_are_rejected(self):
        with self.assertRaises(ValueError):
            self.manager.add_rule(self.source, "Price > 1", by="Missing")
        with self.assertRaises(ValueError):
            self.manager.add_rule(self.source, "Price > 1", severity="loud")
        with self.assertRaises(Exception):
            self.manager.add_rule(self.source, "NoSuchColumn > 1")


if __name__ == "__main__":
    unittest.main()
