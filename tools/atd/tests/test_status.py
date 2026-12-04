import json
import tempfile
import unittest
from pathlib import Path

from tools.atd.audit import append_event
from tools.atd.init_run import init_run
from tools.atd.progress import update_module
from tools.atd.run_state import update_phase
from tools.atd.status import build_run_status


class StatusTest(unittest.TestCase):
    def make_run(self, tmp: str) -> Path:
        root = Path(tmp)
        doc = root / "prd.md"
        doc.write_text("# PRD", encoding="utf-8")
        return init_run(root / ".atd", "P1", "RUN-1", [doc])

    def test_status_from_events_phases_and_modules(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            update_phase(run_dir, "A1", "running")
            update_phase(run_dir, "A1", "passed")
            append_event(run_dir, {"event": "phase_started", "phase": "A6"})
            (run_dir / "artifacts" / "module-plan.json").write_text(
                json.dumps({"modules": {"order": {}, "payment": {}}}), encoding="utf-8"
            )
            update_module(run_dir, "A6", "order", "passed")
            update_module(run_dir, "A6", "payment", "running")
            status = build_run_status(run_dir)
            self.assertEqual(status["current_phase"], "A6")
            self.assertEqual(status["active_phases"], ["A6"])
            self.assertEqual(status["progress"]["total_modules"], 2)
            self.assertEqual(status["progress"]["finished_modules"], 1)
            self.assertEqual(status["progress"]["running_modules"], ["payment"])

    def test_finished_phase_is_not_active(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            append_event(run_dir, {"event": "phase_started", "phase": "A1"})
            append_event(run_dir, {"event": "phase_finished", "phase": "A1"})
            status = build_run_status(run_dir)
            self.assertEqual(status["active_phases"], [])
            self.assertIsNone(status["current_phase"])

    def test_parallel_phases_are_listed(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            append_event(run_dir, {"event": "phase_started", "phase": "A6"})
            append_event(run_dir, {"event": "phase_started", "phase": "A7"})
            status = build_run_status(run_dir)
            self.assertEqual(status["active_phases"], ["A6", "A7"])
            self.assertEqual(status["current_phase"], "A7")

    def test_malformed_events_do_not_crash(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            path = run_dir / "logs" / "audit.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("{bad\n", encoding="utf-8")
            status = build_run_status(run_dir)
            self.assertIsNone(status["current_phase"])
            self.assertEqual(status["active_phases"], [])

    def test_invalid_utf8_events_do_not_crash(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            path = run_dir / "logs" / "audit.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'{"event": "phase_started", "phase": "A6", "message": "\xe4\xb8')
            status = build_run_status(run_dir)
            self.assertIsNone(status["current_phase"])
            self.assertEqual(status["active_phases"], [])
            self.assertIsNone(status["last_event_at"])

    def test_missing_progress_files_are_zero(self):
        with tempfile.TemporaryDirectory() as tmp:
            status = build_run_status(self.make_run(tmp))
            self.assertEqual(status["progress"], {
                "total_modules": 0, "finished_modules": 0, "running_modules": [],
            })

    def test_pending_decisions_from_conflicts_and_gates(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            (run_dir / "artifacts" / "conflict-ir.json").write_text(
                json.dumps({"conflicts": [{"id": "C1", "description": "R-07 vs R-09", "status": "open"}]}),
                encoding="utf-8",
            )
            (run_dir / "gates" / "rule-conflicts.json").write_text(
                json.dumps({"status": "fail", "conflicts": ["mandatory weakened"]}),
                encoding="utf-8",
            )
            append_event(run_dir, {"event": "decision_required", "phase": "A1", "message": "confirm R-07"})
            status = build_run_status(run_dir)
            sources = [d["source"] for d in status["pending_decisions"]]
            self.assertEqual(sources, ["event", "conflict_ir", "rule_conflicts"])

    def test_legacy_run_without_events(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = self.make_run(tmp)
            status = build_run_status(run_dir)
            self.assertIsNone(status["current_phase"])
            self.assertIsNone(status["last_event_at"])
