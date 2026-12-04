import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.gate import check_gate
from tools.atd.validate import validate_artifact

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"
SCHEMAS = ROOT / "schemas"


def g4_artifacts(
    verdict: str = "pass",
    review_status: str = "complete",
    blockers=None,
    include_review: bool = True,
) -> dict:
    artifacts = {
        "requirement_ir": {
            "requirements": [{"id": "REQ-1", "priority": "P0"}]
        },
        "test_point_ir": {
            "test_points": [{"id": "TP-1", "requirement_ids": ["REQ-1"]}]
        },
        "test_case_ir": {
            "test_cases": [
                {
                    "case_id": "TC-1",
                    "test_point_ids": ["TP-1"],
                    "requirement_ids": ["REQ-1"],
                    "expected_results": ["accepted"],
                    "source_refs": [{"document": "PRD-1#1"}],
                    "preconditions": ["user is logged in"],
                    "test_data": [{"amount": 200}],
                    "steps": ["submit the order"],
                }
            ]
        },
    }
    if include_review:
        artifacts["review_report"] = {
            "verdict": verdict,
            "review_status": review_status,
            "blockers": blockers or [],
            "score": 95,
        }
    return artifacts


class EmptyGateTest(unittest.TestCase):
    def test_g1_rejects_missing_requirement_ir(self):
        result = check_gate("G1", {})
        self.assertEqual(result["status"], "fail")

    def test_g1_rejects_empty_requirements(self):
        result = check_gate("G1", {"requirement_ir": {"requirements": []}})
        self.assertEqual(result["status"], "fail")

    def test_g3_rejects_missing_test_points(self):
        artifacts = {
            "requirement_ir": {
                "requirements": [
                    {"id": "REQ-1", "description": "no special dimensions"}
                ]
            }
        }
        result = check_gate("G3", artifacts)
        self.assertEqual(result["status"], "fail")

    def test_g3_rejects_empty_test_points(self):
        artifacts = {
            "requirement_ir": {
                "requirements": [
                    {"id": "REQ-1", "description": "no special dimensions"}
                ]
            },
            "test_point_ir": {"test_points": []},
        }
        result = check_gate("G3", artifacts)
        self.assertEqual(result["status"], "fail")

    def test_g4_rejects_empty_cases(self):
        artifacts = g4_artifacts()
        artifacts["test_case_ir"] = {"test_cases": []}
        result = check_gate("G4", artifacts)
        self.assertEqual(result["status"], "fail")

    def test_g5_rejects_empty_run(self):
        result = check_gate(
            "G5",
            {
                "review_report": {
                    "verdict": "pass",
                    "review_status": "complete",
                    "blockers": [],
                }
            },
        )
        self.assertEqual(result["status"], "fail")


class G4ReviewerVerdictTest(unittest.TestCase):
    def test_g4_passes_with_pass_verdict(self):
        self.assertEqual(check_gate("G4", g4_artifacts())["status"], "pass")

    def test_g4_fails_on_repair_verdict(self):
        result = check_gate("G4", g4_artifacts(verdict="repair"))
        self.assertEqual(result["status"], "fail")

    def test_g4_fails_on_fail_verdict(self):
        result = check_gate("G4", g4_artifacts(verdict="fail"))
        self.assertEqual(result["status"], "fail")

    def test_g4_fails_without_review_report(self):
        result = check_gate("G4", g4_artifacts(include_review=False))
        self.assertEqual(result["status"], "fail")

    def test_g4_fails_when_review_not_complete(self):
        result = check_gate("G4", g4_artifacts(review_status="draft"))
        self.assertEqual(result["status"], "fail")


class CaseQualityTest(unittest.TestCase):
    def test_schema_rejects_empty_execution_fields(self):
        data = {
            "artifact_id": "TC-IR-1",
            "artifact_type": "test_case_ir",
            "schema_version": "1.0",
            "project_id": "P1",
            "task_id": "T1",
            "source_refs": [{"document": "PRD-1#1"}],
            "created_by": "test",
            "created_at": "2026-12-04T10:00:00Z",
            "version": 1,
            "content_hash": "sha256:" + "c" * 64,
            "status": "draft",
            "quality_status": "pending",
            "lineage": [],
            "supersedes": None,
            "test_cases": [
                {
                    "case_id": "TC-1",
                    "title": "empty case",
                    "module": "order",
                    "priority": "P0",
                    "test_type": "functional",
                    "design_method": "scenario",
                    "preconditions": [],
                    "test_data": [],
                    "steps": [],
                    "expected_results": [],
                    "requirement_ids": [],
                    "test_point_ids": ["TP-1"],
                    "source_refs": [{"document": "PRD-1#1"}],
                    "version": 1,
                    "change_status": "NEW",
                    "status": "draft",
                }
            ],
        }
        errors = validate_artifact(data, SCHEMAS / "test-case-ir.schema.json", SCHEMAS)
        self.assertTrue(errors)

    def test_g4_blocks_empty_execution_fields(self):
        artifacts = g4_artifacts()
        case = artifacts["test_case_ir"]["test_cases"][0]
        case["preconditions"] = []
        case["test_data"] = []
        case["steps"] = []
        result = check_gate("G4", artifacts)
        self.assertEqual(result["status"], "fail")
        joined = " ".join(result["blockers"])
        self.assertIn("preconditions", joined)
        self.assertIn("test_data", joined)
        self.assertIn("steps", joined)


class ValidateArtifactErrorTest(unittest.TestCase):
    def test_malformed_json_is_an_actionable_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.json"
            bad.write_text("{not json", encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(CLI), "validate", "--artifact", str(bad)],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            output = result.stdout + result.stderr
            self.assertNotIn("Traceback", output)
            self.assertIn("JSON 无效", output)


class G5ScoreTest(unittest.TestCase):
    def test_g5_blocks_low_review_score(self):
        from tools.atd.tests.test_full_pipeline import full_artifacts

        artifacts = full_artifacts()
        artifacts["review_report"]["score"] = 80
        result = check_gate("G5", artifacts)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("分数" in blocker for blocker in result["blockers"]))


class G4ScoreTest(unittest.TestCase):
    def test_g4_blocks_low_review_score(self):
        artifacts = g4_artifacts()
        artifacts["review_report"]["score"] = 10
        result = check_gate("G4", artifacts)
        self.assertEqual(result["status"], "fail")

    def test_g4_blocks_critical_finding(self):
        artifacts = g4_artifacts()
        artifacts["review_report"]["findings"] = [
            {
                "finding_id": "F-1",
                "severity": "critical",
                "type": "coverage",
                "message": "missing case",
                "evidence_refs": ["TC-1"],
                "suggestion": "add case",
            }
        ]
        result = check_gate("G4", artifacts)
        self.assertEqual(result["status"], "fail")


class DeterminismTest(unittest.TestCase):
    def test_traceability_and_gate_are_deterministic(self):
        from tools.atd.tests.test_full_pipeline import full_artifacts
        from tools.atd.traceability import build_traceability

        artifacts = full_artifacts()
        first_trace = build_traceability(artifacts)
        second_trace = build_traceability(artifacts)
        self.assertEqual(first_trace, second_trace)
        self.assertEqual(check_gate("G1", artifacts), check_gate("G1", artifacts))


if __name__ == "__main__":
    unittest.main()
