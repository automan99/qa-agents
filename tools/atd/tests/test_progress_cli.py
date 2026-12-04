import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.init_run import init_run

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


def run_cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(CLI), *args], capture_output=True, text=True)


class ProgressCliTest(unittest.TestCase):
    def test_update_phase_emits_start_and_finish(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            result = run_cli(
                "update-phase", "--run-dir", str(run_dir), "--phase", "A1",
                "--status", "running", "--agent", "requirement-analyzer",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            result = run_cli(
                "update-phase", "--run-dir", str(run_dir), "--phase", "A1",
                "--status", "passed", "--agent", "requirement-analyzer",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            events = [
                json.loads(line)
                for line in (run_dir / "logs" / "audit.jsonl").read_text(encoding="utf-8").splitlines()
            ]
            self.assertEqual([e["event"] for e in events], ["phase_started", "phase_finished"])
            self.assertEqual(events[0]["agent"], "requirement-analyzer")
            self.assertEqual(events[1]["status"], "passed")

    def test_emit_event_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            result = run_cli(
                "emit-event", "--run-dir", str(run_dir), "--event", "module_started",
                "--phase", "A6", "--agent", "module-case-designer", "--module", "order",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            event = json.loads((run_dir / "logs" / "audit.jsonl").read_text(encoding="utf-8").splitlines()[0])
            self.assertEqual(event["module"], "order")

    def test_emit_event_rejects_unknown_kind(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            result = run_cli(
                "emit-event", "--run-dir", str(run_dir), "--event", "nope", "--phase", "A1",
            )
            self.assertEqual(result.returncode, 2)

    def test_update_module_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            result = run_cli(
                "update-module", "--run-dir", str(run_dir), "--phase", "A6",
                "--module", "order", "--status", "running",
                "--agent", "module-case-designer",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            progress = json.loads(
                (run_dir / "artifacts" / "module-progress.json").read_text(encoding="utf-8")
            )
            self.assertEqual(progress["modules"]["order"]["status"], "running")
            events = [
                json.loads(line)
                for line in (run_dir / "logs" / "audit.jsonl").read_text(encoding="utf-8").splitlines()
            ]
            self.assertEqual(events[-1]["event"], "module_started")

    def test_check_gate_emits_gate_event(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            run_cli("check-gate", "--run-dir", str(run_dir), "--gate", "G1")
            events = [
                json.loads(line)
                for line in (run_dir / "logs" / "audit.jsonl").read_text(encoding="utf-8").splitlines()
            ]
            self.assertTrue(any(e["event"] == "gate_evaluated" and e["phase"] == "A1" for e in events))
            self.assertTrue(any(e["event"] == "phase_finished" and e["phase"] == "A1" for e in events))
