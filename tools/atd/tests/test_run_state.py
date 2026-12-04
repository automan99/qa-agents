import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.init_run import init_run
from tools.atd.run_state import update_phase

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


class RunStateTest(unittest.TestCase):
    def test_update_phase_persists(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            update_phase(run_dir, "A1", "passed")
            run = json.loads((run_dir / "run.json").read_text(encoding="utf-8"))
            self.assertEqual(run["phases"]["A1"]["status"], "passed")

    def test_plan_advances_after_phase_update(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            update_phase(run_dir, "A1", "passed")
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "plan",
                    "--run-dir",
                    str(run_dir),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            plan = json.loads((run_dir / "plan.json").read_text(encoding="utf-8"))
            self.assertEqual(plan["ready"], ["A2"])


if __name__ == "__main__":
    unittest.main()
