import tempfile
import unittest
from pathlib import Path

from tools.atd.audit import append_event, read_events


class AuditTest(unittest.TestCase):
    def test_append_and_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            append_event(run_dir, {"event": "run_started", "phase": "A1"})
            append_event(run_dir, {"event": "gate_passed", "gate": "G1"})
            events = read_events(run_dir)
            self.assertEqual(len(events), 2)
            self.assertEqual(events[0]["event"], "run_started")
            self.assertIn("timestamp", events[0])

    def test_malformed_lines_are_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            path = run_dir / "logs" / "audit.jsonl"
            path.parent.mkdir(parents=True)
            path.write_text(
                "{bad json\n"
                '{"event": "ok", "timestamp": "2026-12-04T10:00:00Z"}\n',
                encoding="utf-8",
            )
            events = read_events(run_dir)
            self.assertEqual([event["event"] for event in events], ["ok"])

    def test_missing_audit_file_returns_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(read_events(Path(tmp)), [])


if __name__ == "__main__":
    unittest.main()
