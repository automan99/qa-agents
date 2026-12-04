import unittest
from pathlib import Path

from tools.atd.validate import validate_artifact

SCHEMAS = Path(__file__).resolve().parents[3] / "schemas"
HASH = "sha256:" + "d" * 64


def envelope(artifact_id: str, artifact_type: str) -> dict:
    return {
        "artifact_id": artifact_id,
        "artifact_type": artifact_type,
        "schema_version": "1.0",
        "project_id": "P1",
        "task_id": "T1",
        "source_refs": [{"document": "PRD-1@v2#1"}],
        "created_by": "test",
        "created_at": "2026-12-04T10:00:00Z",
        "version": 1,
        "content_hash": HASH,
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
    }


class M2SchemaTest(unittest.TestCase):
    def assert_valid(self, data: dict, schema_name: str) -> None:
        errors = validate_artifact(data, SCHEMAS / schema_name, SCHEMAS)
        self.assertEqual(errors, [])

    def test_document_diff_ir(self):
        data = {
            **envelope("DD-IR-1", "document_diff_ir"),
            "document_id": "PRD-1",
            "old_version": "v1",
            "new_version": "v2",
            "changes": [
                {
                    "change_id": "CHG-TXT-1",
                    "section": "1.1",
                    "change_type": "MODIFY",
                    "old_hash": HASH,
                    "new_hash": HASH,
                    "summary": "minimum changed",
                }
            ],
        }
        self.assert_valid(data, "document-diff-ir.schema.json")

    def test_change_ir(self):
        data = {
            **envelope("CHG-IR-1", "change_ir"),
            "changes": [
                {
                    "change_id": "CHG-1",
                    "change_type": "MODIFY",
                    "entity_type": "business_rule",
                    "entity_id": "BR-1",
                    "before": {"minimum": 100},
                    "after": {"minimum": 200},
                    "change_dimensions": ["business_rule", "boundary"],
                    "source_refs": [{"document": "PRD-1@v2#1"}],
                    "confidence": 0.96,
                    "requires_confirmation": False,
                }
            ],
        }
        self.assert_valid(data, "change-ir.schema.json")

    def test_impact_ir(self):
        data = {
            **envelope("IMP-IR-1", "impact_ir"),
            "impact_id": "IMP-1",
            "change_id": "CHG-1",
            "affected_assets": [
                {
                    "asset_id": "TP-1",
                    "impact_type": "MODIFY",
                    "impact_level": "HIGH",
                    "reason": "boundary changed",
                },
                {
                    "asset_id": "TC-1",
                    "impact_type": "MODIFY",
                    "impact_level": "HIGH",
                    "reason": "expected result changed",
                },
            ],
        }
        self.assert_valid(data, "impact-ir.schema.json")

    def test_change_set(self):
        data = {
            **envelope("CS-IR-1", "change_set"),
            "change_set_id": "CS-1",
            "base_version": "V1",
            "target_version": "V2",
            "changes": [
                {"asset_id": "TC-1", "action": "MODIFIED"},
                {"asset_id": "TC-2", "action": "UNCHANGED"},
            ],
            "review_status": "PENDING",
        }
        self.assert_valid(data, "change-set.schema.json")

    def test_regression_report(self):
        data = {
            **envelope("REG-1", "regression_report"),
            "report_id": "REG-1",
            "change_set_id": "CS-1",
            "unaffected_assets_verified": True,
            "regressions": [],
            "verdict": "pass",
            "review_status": "COMPLETE",
        }
        self.assert_valid(data, "regression-report.schema.json")


if __name__ == "__main__":
    unittest.main()
