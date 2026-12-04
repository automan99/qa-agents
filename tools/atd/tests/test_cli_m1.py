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


def write_run(run_dir: Path) -> None:
    (run_dir / "artifacts").mkdir(parents=True)
    (run_dir / "gates").mkdir()
    run = {
        "run_id": "R1",
        "project_id": "P1",
        "task_id": "R1",
        "dag": "first-design",
        "state": "running",
        "created_at": "2026-12-04T10:00:00Z",
        "schema_version": "1.0",
        "tool_contract_version": "1.0",
        "inputs": [],
        "phases": {"A1": {"status": "passed"}},
        "artifacts": [],
        "gates": {},
    }
    (run_dir / "run.json").write_text(json.dumps(run), encoding="utf-8")


class CliM1Test(unittest.TestCase):
    def test_plan_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            result = run_cli("plan", "--run-dir", str(run_dir))
            self.assertEqual(result.returncode, 0, result.stderr)
            plan = json.loads((run_dir / "plan.json").read_text(encoding="utf-8"))
            self.assertEqual(plan["ready"], ["A2"])

    def test_group_modules_command(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            points = {
                "artifact_type": "test_point_ir",
                "test_points": [
                    {"id": "TP-1", "module": "order"},
                    {"id": "TP-2", "module": "payment"},
                    {"id": "TP-3", "module": "order"},
                ],
            }
            (run_dir / "artifacts" / "test-point-ir.json").write_text(
                json.dumps(points), encoding="utf-8"
            )
            result = run_cli("group-modules", "--run-dir", str(run_dir))
            self.assertEqual(result.returncode, 0, result.stderr)
            groups = json.loads(
                (run_dir / "artifacts" / "module-groups.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(groups, {"order": ["TP-1", "TP-3"], "payment": ["TP-2"]})

    def test_validate_skips_ancillary_json_without_artifact_type(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            (run_dir / "artifacts" / "assembly-narrative.json").write_text(
                json.dumps({"pending_items": []}), encoding="utf-8"
            )
            result = run_cli("validate", "--run-dir", str(run_dir))
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("已校验 0 个产物", result.stdout)

    def test_validate_rejects_envelope_like_json_without_artifact_type(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            (run_dir / "artifacts" / "bad.json").write_text(
                json.dumps({"artifactType": "test_case_ir"}), encoding="utf-8"
            )
            result = run_cli("validate", "--run-dir", str(run_dir))
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("bad.json", result.stdout + result.stderr)

    def test_merge_cases_command(self):
        def envelope(case_ids):
            return {
                "artifact_id": "TC-IR-MODULE",
                "artifact_type": "test_case_ir",
                "schema_version": "1.0",
                "project_id": "P1",
                "task_id": "T1",
                "source_refs": [{"document": "PRD-1"}],
                "created_by": "test",
                "created_at": "2026-12-04T10:00:00Z",
                "version": 1,
                "content_hash": "sha256:" + "e" * 64,
                "status": "draft",
                "quality_status": "pending",
                "lineage": [],
                "supersedes": None,
                "test_cases": [
                    {
                        "case_id": case_id,
                        "title": "case",
                        "module": "order",
                        "priority": "P1",
                        "test_type": "functional",
                        "design_method": "scenario",
                        "preconditions": ["p"],
                        "test_data": [{"x": 1}],
                        "steps": ["s"],
                        "expected_results": ["ok"],
                        "requirement_ids": ["REQ-1"],
                        "test_point_ids": ["TP-1"],
                        "source_refs": [{"document": "PRD-1"}],
                        "version": 1,
                        "change_status": "NEW",
                        "status": "draft",
                    }
                    for case_id in case_ids
                ],
            }

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            cases_dir = run_dir / "artifacts" / "cases"
            cases_dir.mkdir()
            (cases_dir / "order.json").write_text(
                json.dumps(envelope(["TC-1", "TC-2"])), encoding="utf-8"
            )
            (cases_dir / "payment.json").write_text(
                json.dumps(envelope(["TC-3"])), encoding="utf-8"
            )
            result = run_cli("merge-cases", "--run-dir", str(run_dir))
            self.assertEqual(result.returncode, 0, result.stderr)
            merged = json.loads(
                (run_dir / "artifacts" / "test-case-ir.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(len(merged["test_cases"]), 3)
            self.assertEqual(merged["artifact_type"], "test_case_ir")

    def test_merge_cases_rejects_invalid_module_artifact(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            cases_dir = run_dir / "artifacts" / "cases"
            cases_dir.mkdir()
            (cases_dir / "bad.json").write_text(
                json.dumps(
                    {
                        "artifact_type": "test_case_ir",
                        "test_cases": [{"case_id": "TC-1"}],
                    }
                ),
                encoding="utf-8",
            )
            result = run_cli("merge-cases", "--run-dir", str(run_dir))
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("bad.json", result.stderr)


if __name__ == "__main__":
    unittest.main()
