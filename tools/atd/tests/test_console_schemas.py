import unittest
from pathlib import Path

from tools.atd.validate import validate_artifact

SCHEMAS = Path(__file__).resolve().parents[3] / "schemas"
HASH = "sha256:" + "a" * 64


def envelope(artifact_id: str, artifact_type: str) -> dict:
    return {
        "artifact_id": artifact_id, "artifact_type": artifact_type,
        "schema_version": "1.0", "project_id": "P1", "task_id": "T1",
        "source_refs": [{"document": "PRD-1@v1#1"}], "created_by": "test",
        "created_at": "2026-12-04T10:00:00Z", "version": 1,
        "content_hash": HASH, "status": "draft", "quality_status": "pending",
        "lineage": [], "supersedes": None,
    }


def point(**overrides) -> dict:
    data = {
        "id": "TP-1", "title": "timeout", "module": "order",
        "category": "state", "requirement_ids": ["R-1"],
        "source_refs": [{"document": "PRD-1@v1#1"}], "status": "active",
    }
    data.update(overrides)
    return data


class ConsoleSchemaTest(unittest.TestCase):
    def assert_valid(self, data: dict, schema_name: str) -> None:
        errors = validate_artifact(data, SCHEMAS / schema_name, SCHEMAS)
        self.assertEqual(errors, [])

    def test_test_point_console_fields(self):
        data = {
            **envelope("TP-IR-1", "test_point_ir"),
            "test_points": [point(
                priority="P0",
                coverage_dimensions=["state_transition", "boundary"],
                interface_refs=[{
                    "operation_id": "cancelOrder", "method": "POST",
                    "path": "/orders/{id}/cancel",
                }],
                expected_summary="order cancelled after 15 minutes",
            )],
        }
        self.assert_valid(data, "test-point-ir.schema.json")

    def test_invalid_priority_rejected(self):
        data = {
            **envelope("TP-IR-2", "test_point_ir"),
            "test_points": [point(priority="P9")],
        }
        errors = validate_artifact(
            data, SCHEMAS / "test-point-ir.schema.json", SCHEMAS
        )
        self.assertTrue(errors)

    def test_test_case_console_fields(self):
        data = {
            **envelope("TC-IR-1", "test_case_ir"),
            "test_cases": [{
                "case_id": "TC-1", "title": "timeout", "module": "order",
                "priority": "P1", "test_type": "functional",
                "design_method": "state-transition",
                "preconditions": ["order pending"],
                "test_data": [{"minutes": 16}],
                "steps": ["wait 16 minutes"],
                "expected_results": ["order cancelled"],
                "requirement_ids": ["R-1"], "test_point_ids": ["TP-1"],
                "source_refs": [{"document": "PRD-1@v1#1"}],
                "version": 1, "change_status": "NEW", "status": "draft",
                "coverage_dimensions": ["state_transition"],
                "interface_refs": [{"operation_id": "cancelOrder"}],
            }],
        }
        self.assert_valid(data, "test-case-ir.schema.json")

    def test_requirement_hierarchy_fields(self):
        data = {
            **envelope("REQ-IR-1", "requirement_ir"),
            "requirements": [{
                "id": "REQ-1", "title": "timeout",
                "description": "order times out", "type": "functional",
                "priority": "P0",
                "acceptance_criteria": ["cancelled after 15 minutes"],
                "source_refs": [{"document": "PRD-1@v1#1"}],
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
                "feature_ref": "F-ORDER", "layer": "系统",
                "sub_feature_ref": "SF-TIMEOUT",
            }],
        }
        self.assert_valid(data, "requirement-ir.schema.json")

    def test_run_manifest_host(self):
        base = {
            "run_id": "R1", "project_id": "P1", "task_id": "R1",
            "dag": "first-design", "state": "running",
            "created_at": "2026-12-04T10:00:00Z",
            "schema_version": "1.8", "tool_contract_version": "1.8",
            "inputs": [], "phases": {},
        }
        self.assert_valid({**base, "host": "claude-code"}, "run-manifest.schema.json")
        errors = validate_artifact(
            {**base, "host": "unknown"},
            SCHEMAS / "run-manifest.schema.json", SCHEMAS,
        )
        self.assertTrue(errors)
