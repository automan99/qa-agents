import unittest
from pathlib import Path

from tools.atd.validate import validate_artifact

SCHEMAS = Path(__file__).resolve().parents[3] / "schemas"


class ValidateTest(unittest.TestCase):
    def test_valid_requirement_ir_passes(self):
        data = {
            "artifact_id": "REQ-IR-001",
            "artifact_type": "requirement_ir",
            "schema_version": "1.0",
            "project_id": "P1",
            "task_id": "T1",
            "source_refs": [{"document": "PRD-001@v1#1.1"}],
            "created_by": "requirement-analyzer",
            "created_at": "2026-12-04T10:00:00Z",
            "version": 1,
            "content_hash": "sha256:" + "0" * 64,
            "status": "draft",
            "quality_status": "pending",
            "lineage": [],
            "supersedes": None,
            "requirements": [
                {
                    "id": "REQ-001",
                    "title": "Minimum order amount",
                    "description": "Orders below 200 are rejected.",
                    "type": "functional",
                    "priority": "P0",
                    "acceptance_criteria": ["199.99 rejected", "200 accepted"],
                    "source_refs": [{"document": "PRD-001@v1#1.1"}],
                    "trust_level": "explicit_requirement",
                    "confidence": 1.0,
                    "status": "active",
                }
            ],
        }
        errors = validate_artifact(
            data, SCHEMAS / "requirement-ir.schema.json", SCHEMAS
        )
        self.assertEqual(errors, [])

    def test_missing_source_refs_fails(self):
        data = {"artifact_id": "R", "artifact_type": "requirement_ir", "requirements": []}
        errors = validate_artifact(
            data, SCHEMAS / "requirement-ir.schema.json", SCHEMAS
        )
        self.assertTrue(any("source_refs" in error for error in errors))


if __name__ == "__main__":
    unittest.main()
