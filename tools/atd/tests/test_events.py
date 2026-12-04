import tempfile
import unittest
from pathlib import Path

from tools.atd.audit import append_event, read_events
from tools.atd.events import EVENT_KINDS, emit_event


class EventsTest(unittest.TestCase):
    def test_emit_event_writes_typed_record(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            record = emit_event(
                run_dir, "module_started",
                phase="A6", agent="module-case-designer", module="order",
            )
            self.assertEqual(record["event"], "module_started")
            self.assertEqual(record["phase"], "A6")
            self.assertEqual(record["module"], "order")
            self.assertIn("timestamp", record)
            self.assertEqual(read_events(run_dir), [record])

    def test_emit_event_rejects_unknown_event(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                emit_event(Path(tmp), "made_up", phase="A1")

    def test_emit_event_omits_none_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            record = emit_event(Path(tmp), "phase_started", phase="A1")
            self.assertNotIn("agent", record)
            self.assertNotIn("module", record)

    def test_append_event_returns_record(self):
        with tempfile.TemporaryDirectory() as tmp:
            record = append_event(Path(tmp), {"event": "x"})
            self.assertEqual(record["event"], "x")
            self.assertIn("timestamp", record)

    def test_event_kinds_are_exact(self):
        self.assertEqual(
            EVENT_KINDS,
            frozenset({
                "phase_started", "phase_finished",
                "module_started", "module_finished",
                "gate_evaluated", "artifact_written", "decision_required",
            }),
        )
