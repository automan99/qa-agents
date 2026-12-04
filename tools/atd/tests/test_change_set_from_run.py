import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.change_set import build_change_set_from_cases

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


def baseline_cases() -> list[dict]:
    return [
        {"case_id": "TC-1", "title": "old1", "change_status": "UNCHANGED"},
        {"case_id": "TC-2", "title": "same", "change_status": "UNCHANGED"},
    ]


def candidate_cases() -> list[dict]:
    return [
        {"case_id": "TC-1", "title": "new1", "change_status": "MODIFIED"},
        {"case_id": "TC-2", "title": "same", "change_status": "UNCHANGED"},
        {"case_id": "TC-3", "title": "new", "change_status": "ADDED"},
    ]


class ChangeSetFromCasesTest(unittest.TestCase):
    def test_builds_from_case_lists(self):
        result = build_change_set_from_cases(
            baseline_cases(),
            candidate_cases(),
            {"affected_assets": []},
        )
        actions = {item["asset_id"]: item["action"] for item in result["changes"]}
        self.assertEqual(actions["TC-1"], "MODIFIED")
        self.assertEqual(actions["TC-2"], "UNCHANGED")
        self.assertEqual(actions["TC-3"], "ADDED")

    def test_cli_change_set_from_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            baseline = root / "baseline"
            (baseline / "artifacts").mkdir(parents=True)
            (baseline / "artifacts" / "test-case-ir.json").write_text(
                json.dumps({"test_cases": baseline_cases()}), encoding="utf-8"
            )

            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps(
                    {
                        "run_id": "R-CHG",
                        "project_id": "P1",
                        "task_id": "R-CHG",
                    }
                ),
                encoding="utf-8",
            )
            (run / "artifacts" / "test-case-ir.json").write_text(
                json.dumps({"test_cases": candidate_cases()}), encoding="utf-8"
            )
            impact = run / "artifacts" / "impact-ir.json"
            impact.write_text(
                json.dumps({"affected_assets": []}), encoding="utf-8"
            )
            out = run / "artifacts" / "change-set.json"

            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "change-set-from-run",
                    "--baseline-dir",
                    str(baseline),
                    "--run-dir",
                    str(run),
                    "--impact",
                    str(impact),
                    "--out",
                    str(out),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(data["artifact_type"], "change_set")
            actions = {
                item["asset_id"]: item["action"] for item in data["changes"]
            }
            self.assertEqual(actions["TC-1"], "MODIFIED")
            self.assertEqual(actions["TC-3"], "ADDED")


if __name__ == "__main__":
    unittest.main()
