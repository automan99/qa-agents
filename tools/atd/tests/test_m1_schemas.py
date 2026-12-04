import unittest
from pathlib import Path

from tools.atd.validate import validate_artifact

SCHEMAS = Path(__file__).resolve().parents[3] / "schemas"
HASH = "sha256:" + "a" * 64


def envelope(artifact_id: str, artifact_type: str) -> dict:
    return {
        "artifact_id": artifact_id,
        "artifact_type": artifact_type,
        "schema_version": "1.0",
        "project_id": "P1",
        "task_id": "T1",
        "source_refs": [{"document": "PRD-1@v1#1"}],
        "created_by": "test",
        "created_at": "2026-12-04T10:00:00Z",
        "version": 1,
        "content_hash": HASH,
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
    }


class M1SchemaTest(unittest.TestCase):
    def assert_valid(self, data: dict, schema_name: str) -> None:
        errors = validate_artifact(data, SCHEMAS / schema_name, SCHEMAS)
        self.assertEqual(errors, [])

    def test_strategy_ir(self):
        data = {
            **envelope("STR-IR-1", "strategy_ir"),
            "strategy_id": "STR-1",
            "scope": {"in_scope": ["order"], "out_of_scope": ["inventory"]},
            "objectives": ["verify minimum amount"],
            "risk_level": "HIGH",
            "test_dimensions": ["functional", "boundary"],
            "methods": [
                {
                    "name": "boundary-value",
                    "rationale": "numeric minimum 200",
                    "risks_covered": ["REQ-1"],
                }
            ],
            "coverage_targets": {"requirements": "100%"},
            "key_scenarios": ["199.99 rejected", "200 accepted"],
            "inapplicable_methods": [
                {"name": "performance", "reason": "no threshold defined"}
            ],
            "pending_items": [],
        }
        self.assert_valid(data, "strategy-ir.schema.json")

    def test_test_model_ir(self):
        data = {
            **envelope("TM-IR-1", "test_model_ir"),
            "models": [
                {
                    "id": "TM-1",
                    "type": "state_transition",
                    "description": "order states",
                    "states": ["created", "paid", "cancelled"],
                    "transitions": [
                        {"from": "created", "to": "paid", "event": "pay"}
                    ],
                }
            ],
        }
        self.assert_valid(data, "test-model-ir.schema.json")

    def test_risk_ir(self):
        data = {
            **envelope("RISK-IR-1", "risk_ir"),
            "risks": [
                {
                    "id": "RISK-1",
                    "description": "VIP limit undefined",
                    "category": "requirement_ambiguity",
                    "level": "HIGH",
                    "affected_requirements": ["REQ-2"],
                    "mitigation": "confirm with product owner",
                }
            ],
        }
        self.assert_valid(data, "risk-ir.schema.json")

    def test_experience_context(self):
        data = {
            **envelope("EXP-CTX-1", "experience_context"),
            "experiences": [
                {
                    "id": "EXP-1",
                    "content": "historical minimum amount defect",
                    "source": "defect-history",
                    "applicability": "order amount boundaries",
                    "confidence": 0.8,
                    "reuse_policy": "pattern_only",
                }
            ],
        }
        self.assert_valid(data, "experience-context.schema.json")


if __name__ == "__main__":
    unittest.main()
