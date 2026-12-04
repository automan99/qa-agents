import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


def run_cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(CLI), *args],
        capture_output=True,
        text=True,
    )


class CliM2Test(unittest.TestCase):
    def test_publish_baseline_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "gates").mkdir()
            (run / "artifacts" / "a.json").write_text(
                json.dumps({"artifact_type": "test_case_ir", "status": "draft"}),
                encoding="utf-8",
            )
            (run / "gates" / "C-G4.json").write_text(
                json.dumps({"status": "pass"}), encoding="utf-8"
            )
            (run / "run.json").write_text(
                json.dumps({"run_id": "R1", "project_id": "P1", "dag": "change"}),
                encoding="utf-8",
            )
            baseline = root / "baseline"
            result = run_cli(
                "publish-baseline",
                "--run-dir",
                str(run),
                "--baseline-dir",
                str(baseline),
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue((baseline / "manifest.json").exists())

    def test_publish_baseline_refuses_failed_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "gates").mkdir()
            (run / "gates" / "C-G4.json").write_text(
                json.dumps({"status": "fail"}), encoding="utf-8"
            )
            (run / "run.json").write_text(
                json.dumps({"run_id": "R1", "project_id": "P1", "dag": "change"}),
                encoding="utf-8",
            )
            result = run_cli(
                "publish-baseline",
                "--run-dir",
                str(run),
                "--baseline-dir",
                str(root / "baseline"),
            )
            self.assertNotEqual(result.returncode, 0)

    def test_compare_baseline_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            old = root / "old"
            new = root / "new"
            for target in (old, new):
                (target / "artifacts").mkdir(parents=True)
            (old / "artifacts" / "same.json").write_text("same", encoding="utf-8")
            (new / "artifacts" / "same.json").write_text("same", encoding="utf-8")
            (old / "artifacts" / "changed.json").write_text("old", encoding="utf-8")
            (new / "artifacts" / "changed.json").write_text("new", encoding="utf-8")
            result = run_cli(
                "compare-baseline", "--old", str(old), "--new", str(new)
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            data = json.loads(result.stdout)
            self.assertEqual(data["unchanged"], ["artifacts/same.json"])
            self.assertEqual(data["modified"], ["artifacts/changed.json"])

    def test_change_set_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            base = root / "base.json"
            candidate = root / "candidate.json"
            impact = root / "impact.json"
            out = root / "change-set.json"
            base.write_text(json.dumps({"TC-1": {"v": 1}}), encoding="utf-8")
            candidate.write_text(json.dumps({"TC-1": {"v": 2}}), encoding="utf-8")
            impact.write_text(
                json.dumps({"affected_assets": []}), encoding="utf-8"
            )
            result = run_cli(
                "change-set",
                "--base",
                str(base),
                "--candidate",
                str(candidate),
                "--impact",
                str(impact),
                "--out",
                str(out),
                "--base-version",
                "V2",
                "--target-version",
                "V3",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(data["base_version"], "V2")
            self.assertEqual(data["target_version"], "V3")
            self.assertEqual(data["changes"][0]["action"], "MODIFIED")


    def test_merge_incremental_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            baseline = root / "baseline"
            (baseline / "artifacts").mkdir(parents=True)
            (baseline / "artifacts" / "test-case-ir.json").write_text(
                json.dumps(
                    {
                        "artifact_id": "TC-IR-BASE",
                        "version": 1,
                        "test_cases": [
                            {"case_id": "TC-1", "title": "old"},
                            {"case_id": "TC-2", "title": "same"},
                        ],
                    }
                ),
                encoding="utf-8",
            )
            run = root / "run"
            (run / "artifacts" / "incremental").mkdir(parents=True)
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
            (run / "artifacts" / "incremental" / "order.json").write_text(
                json.dumps(
                    {
                        "artifact_type": "test_case_ir",
                        "test_cases": [
                            {
                                "case_id": "TC-1",
                                "title": "new",
                                "change_status": "MODIFIED",
                            },
                            {
                                "case_id": "TC-3",
                                "title": "add",
                                "change_status": "ADDED",
                            },
                        ],
                    }
                ),
                encoding="utf-8",
            )
            result = run_cli(
                "merge-incremental",
                "--baseline-dir",
                str(baseline),
                "--run-dir",
                str(run),
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            merged = json.loads(
                (run / "artifacts" / "test-case-ir.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(
                [case["case_id"] for case in merged["test_cases"]],
                ["TC-1", "TC-2", "TC-3"],
            )
            self.assertEqual(merged["test_cases"][1]["title"], "same")
            self.assertEqual(merged["version"], 2)
            self.assertEqual(merged["supersedes"], "TC-IR-BASE")


if __name__ == "__main__":
    unittest.main()
