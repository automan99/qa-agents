import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.model_output import validate_model_output

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"
FIXTURES = ROOT / "evaluation" / "model-fixtures"
HASH = "sha256:" + "a" * 64


def requirement_ir(status: str = "draft") -> dict:
    return {
        "artifact_id": "REQ-IR-MODEL",
        "artifact_type": "requirement_ir",
        "schema_version": "1.0",
        "project_id": "P1",
        "task_id": "T1",
        "source_refs": [{"document": "ORD-001@v1#规则"}],
        "created_by": "requirement-analyzer",
        "created_at": "2026-12-04T00:00:00Z",
        "version": 1,
        "content_hash": HASH,
        "status": status,
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
        "requirements": [
            {
                "id": "REQ-1",
                "title": "订单最低金额",
                "description": "普通用户订单金额不得低于 200 元。",
                "type": "functional",
                "priority": "P0",
                "acceptance_criteria": ["199.99 元被拒绝", "200 元成功"],
                "source_refs": [{"document": "ORD-001@v1#规则"}],
                "trust_level": "explicit_requirement",
                "confidence": 1.0,
                "status": "active",
            }
        ],
    }


class ModelOutputTest(unittest.TestCase):
    def test_valid_draft_response_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "requirement-ir.json"
            path.write_text(
                json.dumps(requirement_ir(), ensure_ascii=False),
                encoding="utf-8",
            )
            result = validate_model_output(path)
            self.assertEqual(result["status"], "pass", result["errors"])

    def test_model_response_must_be_draft(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "requirement-ir.json"
            path.write_text(
                json.dumps(requirement_ir(status="approved"), ensure_ascii=False),
                encoding="utf-8",
            )
            result = validate_model_output(path)
            self.assertEqual(result["status"], "fail")
            self.assertTrue(any("draft" in error for error in result["errors"]))

    def test_schema_error_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "requirement-ir.json"
            data = requirement_ir()
            data["requirements"] = []
            path.write_text(json.dumps(data), encoding="utf-8")
            result = validate_model_output(path)
            self.assertEqual(result["status"], "fail")
            self.assertTrue(result["errors"])

    def test_validate_model_output_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "requirement-ir.json"
            path.write_text(
                json.dumps(requirement_ir(), ensure_ascii=False),
                encoding="utf-8",
            )
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "validate-model-output",
                    "--file",
                    str(path),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["status"], "pass")

    def test_recorded_fixtures_and_manifest_exist(self):
        manifest = FIXTURES / "manifest.yaml"
        self.assertTrue(manifest.exists())
        text = manifest.read_text(encoding="utf-8")
        self.assertIn("live_model_verified: false", text)
        for name in (
            "requirement-ir.json",
            "business-rule-ir.json",
            "requirement-quality-report.json",
            "conflict-ir.json",
        ):
            self.assertTrue((FIXTURES / "recorded" / name).is_file(), name)

    def test_model_contract_runner_passes(self):
        result = subprocess.run(
            [sys.executable, str(ROOT / "evaluation" / "run_model_contract.py")],
            capture_output=True,
            text=True,
            cwd=ROOT,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["status"], "pass", report["errors"])
        self.assertFalse(report["live_model_verified"])
        self.assertEqual(report["validated"], 4)

    def test_contract_runner_accepts_alternate_response_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            responses = root / "captured"
            responses.mkdir()
            (responses / "requirement-ir.json").write_text(
                json.dumps(requirement_ir(), ensure_ascii=False),
                encoding="utf-8",
            )
            manifest = root / "manifest.yaml"
            manifest.write_text(
                "version: '1.0'\n"
                "provenance: live-recording\n"
                "live_model_verified: false\n"
                "agent: requirement-analyzer\n"
                "responses:\n"
                "  - file: requirement-ir.json\n"
                "    artifact_type: requirement_ir\n",
                encoding="utf-8",
            )
            result = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "evaluation" / "run_model_contract.py"),
                    "--manifest",
                    str(manifest),
                    "--responses-dir",
                    str(responses),
                ],
                capture_output=True,
                text=True,
                cwd=ROOT,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            report = json.loads(result.stdout)
            self.assertEqual(report["status"], "pass", report["errors"])
            self.assertEqual(report["validated"], 1)

    def test_live_recorded_model_contract_passes(self):
        result = subprocess.run(
            [
                sys.executable,
                str(ROOT / "evaluation" / "run_model_contract.py"),
                "--manifest",
                str(FIXTURES / "live" / "manifest.yaml"),
            ],
            capture_output=True,
            text=True,
            cwd=ROOT,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["status"], "pass", report["errors"])
        self.assertTrue(report["live_model_verified"])
        self.assertEqual(report["validated"], 1)


if __name__ == "__main__":
    unittest.main()
