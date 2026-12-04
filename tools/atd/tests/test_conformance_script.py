import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.tests.test_eval import FILES, full_artifacts
from tools.atd.tests.test_full_pipeline import full_artifacts as pipeline_artifacts

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "conformance" / "run_conformance.py"


class ConformanceScriptTest(unittest.TestCase):
    def test_conformance_script_runs_and_reports_g1_failure(self):
        artifacts = pipeline_artifacts()
        artifacts["requirement_ir"]["requirements"][1]["ambiguities"] = [
            {
                "id": "AMB-1",
                "description": "VIP limit is undefined",
                "severity": "high",
                "status": "open",
            }
        ]
        artifacts["requirement_quality_report"]["blocking_items"] = [
            "VIP limit is undefined"
        ]

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            (run_dir / "artifacts").mkdir(parents=True)
            for artifact_type, data in artifacts.items():
                (run_dir / "artifacts" / FILES[artifact_type]).write_text(
                    json.dumps(data, ensure_ascii=False), encoding="utf-8"
                )
            result = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--run-dir",
                    str(run_dir),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            report = json.loads(result.stdout)
            self.assertEqual(report["g1"], "fail")
            self.assertEqual(report["problems"], [])


class CheckGateStateTest(unittest.TestCase):
    def test_check_gate_updates_run_state(self):
        from tools.atd.init_run import init_run

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD", encoding="utf-8")
            run_dir = init_run(root / ".atd", "P1", "RUN-1", [doc])
            requirement_ir = full_artifacts()["requirement_ir"]
            (run_dir / "artifacts" / "requirement-ir.json").write_text(
                json.dumps(requirement_ir), encoding="utf-8"
            )
            result = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "tools" / "atd" / "cli.py"),
                    "check-gate",
                    "--gate",
                    "G1",
                    "--run-dir",
                    str(run_dir),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            run = json.loads((run_dir / "run.json").read_text(encoding="utf-8"))
            self.assertEqual(run["phases"]["A1"]["status"], "passed")
            self.assertEqual(run["gates"]["G1"], "pass")


if __name__ == "__main__":
    unittest.main()
