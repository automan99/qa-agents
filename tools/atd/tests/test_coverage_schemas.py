"""覆盖义务 v2 产物 schema 测试。"""
import unittest
from pathlib import Path

from tools.atd.validate import schema_for_artifact, validate_artifact

SCHEMAS = Path(__file__).resolve().parents[3] / "schemas"
HASH = "sha256:" + "a" * 64


def envelope(artifact_type, schema_version="2.0"):
    return {
        "artifact_id": "X-1", "artifact_type": artifact_type,
        "schema_version": schema_version, "project_id": "P1", "task_id": "T1",
        "source_refs": [{"document": "PRD-1"}], "created_by": "test",
        "created_at": "2026-12-04T10:00:00Z", "version": 1,
        "content_hash": HASH, "status": "draft", "quality_status": "pending",
    }


def base_case():
    return {
        "case_id": "TC-1", "title": "t", "module": "m", "priority": "P0",
        "test_type": "functional", "design_method": "boundary-value",
        "preconditions": ["p"], "test_data": [{"amount": 1}],
        "steps": ["s"], "expected_results": ["e"],
        "requirement_ids": ["REQ-1"], "test_point_ids": ["TP-1"],
        "source_refs": [{"document": "PRD-1"}], "version": 1,
        "change_status": "NEW", "status": "draft",
    }


def v2_case_fields():
    return {
        "objective": "验证金额低于最小值时订单被拒绝",
        "postconditions": ["订单未创建"],
        "environment": ["API v1"],
        "pass_fail_criteria": ["HTTP 400"],
        "coverage_obligation_ids": ["COB-BND-3f9a1c2e"],
        "coverage_evidence": [{
            "obligation_id": "COB-BND-3f9a1c2e",
            "boundary_field": "amount",
            "boundary_value": 0,
            "expected_outcome": "HTTP 400 + ERR-AMOUNT-MIN",
        }],
        "quality_self_check": {},
    }


def base_point():
    return {
        "id": "TP-1", "title": "t", "module": "m", "category": "boundary",
        "requirement_ids": ["REQ-1"],
        "source_refs": [{"document": "PRD-1"}], "status": "draft",
    }


def waiver_fields():
    return {
        "waiver_id": "WVR-2026-0012",
        "obligation_id": "COB-EXC-TIMEOUT-7c1d",
        "risk_level": "HIGH",
        "reason_code": "environment_unavailable",
        "rationale": "测试环境无法模拟银行侧超时",
        "residual_risk": "首次真实超时时可能暴露错误提示",
        "residual_risk_owner": "payments-oncall@example.com",
        "compensating_verification": [{
            "type": "contract_test",
            "description": "银行超时响应映射契约测试",
            "evidence_ref": "TC-CONTRACT-BANK-014",
        }],
        "remediation_plan": {
            "description": "预发环境接入故障注入并补真实超时用例",
            "target_date": "2027-01-15",
        },
        "approved_by": ["qa-lead@example.com"],
        "approved_at": "2026-12-04T10:00:00Z",
        "expires_at": "2027-01-03T10:00:00Z",
        "ledger_digest": HASH,
        "signature": "hmac-sha256:" + "b" * 64,
    }


class CoverageSchemaTest(unittest.TestCase):
    def validate(self, data, schema_name):
        return validate_artifact(data, SCHEMAS / schema_name, SCHEMAS)

    def test_v2_case_requires_iso_fields(self):
        data = {**envelope("test_case_ir"), "test_cases": [base_case()]}
        errors = self.validate(data, "test-case-ir.schema.json")
        self.assertTrue(any("objective" in e for e in errors))

    def test_v1_case_remains_valid(self):
        data = {**envelope("test_case_ir", "1.0"), "test_cases": [base_case()]}
        self.assertEqual(self.validate(data, "test-case-ir.schema.json"), [])

    def test_v2_case_with_iso_fields_valid(self):
        case = {**base_case(), **v2_case_fields()}
        data = {**envelope("test_case_ir"), "test_cases": [case]}
        self.assertEqual(self.validate(data, "test-case-ir.schema.json"), [])

    def test_v2_case_coverage_evidence_requires_obligation_id(self):
        case = {**base_case(), **v2_case_fields()}
        case["coverage_evidence"] = [{"boundary_value": 0}]
        data = {**envelope("test_case_ir"), "test_cases": [case]}
        errors = self.validate(data, "test-case-ir.schema.json")
        self.assertTrue(any("obligation_id" in e for e in errors))

    def test_v2_point_requires_coverage_fields(self):
        data = {**envelope("test_point_ir"), "test_points": [base_point()]}
        errors = self.validate(data, "test-point-ir.schema.json")
        self.assertTrue(any("coverage_obligation_ids" in e for e in errors))
        self.assertTrue(any("coverage_evidence" in e for e in errors))

    def test_v1_point_remains_valid(self):
        data = {
            **envelope("test_point_ir", "1.0"),
            "test_points": [base_point()],
        }
        self.assertEqual(self.validate(data, "test-point-ir.schema.json"), [])

    def test_v2_point_with_coverage_fields_valid(self):
        point = {
            **base_point(),
            "coverage_obligation_ids": ["COB-1"],
            "coverage_evidence": [{"obligation_id": "COB-1"}],
        }
        data = {**envelope("test_point_ir"), "test_points": [point]}
        self.assertEqual(self.validate(data, "test-point-ir.schema.json"), [])

    def test_v2_risk_requires_obligation_ids(self):
        risk = {
            "id": "RISK-1", "description": "d", "category": "c",
            "level": "HIGH", "affected_requirements": ["REQ-1"],
            "mitigation": "m",
        }
        data = {**envelope("risk_ir"), "risks": [risk]}
        errors = self.validate(data, "risk-ir.schema.json")
        self.assertTrue(any("obligation_ids" in e for e in errors))

    def test_v1_risk_remains_valid(self):
        risk = {
            "id": "RISK-1", "description": "d", "category": "c",
            "level": "HIGH", "affected_requirements": ["REQ-1"],
            "mitigation": "m",
        }
        data = {**envelope("risk_ir", "1.0"), "risks": [risk]}
        self.assertEqual(self.validate(data, "risk-ir.schema.json"), [])

    def test_v2_risk_with_obligation_ids_valid(self):
        risk = {
            "id": "RISK-1", "description": "d", "category": "c",
            "level": "HIGH", "affected_requirements": ["REQ-1"],
            "mitigation": "m", "obligation_ids": ["COB-1"],
        }
        data = {**envelope("risk_ir"), "risks": [risk]}
        self.assertEqual(self.validate(data, "risk-ir.schema.json"), [])

    def test_disposition_and_review_obligations_schemas(self):
        disposition = {**envelope("coverage_disposition_ir", "1.0"),
                       "dispositions": [{
                           "obligation_id": "COB-1",
                           "requested_disposition": "pending",
                           "rationale": "missing timeout",
                           "question": "what timeout?",
                       }]}
        self.assertEqual(
            self.validate(disposition, "coverage-disposition-ir.schema.json"), []
        )

    def test_pending_disposition_requires_question(self):
        disposition = {**envelope("coverage_disposition_ir", "1.0"),
                       "dispositions": [{
                           "obligation_id": "COB-1",
                           "requested_disposition": "pending",
                           "rationale": "missing timeout",
                       }]}
        errors = self.validate(
            disposition, "coverage-disposition-ir.schema.json"
        )
        self.assertTrue(any("question" in e for e in errors))

    def test_not_applicable_disposition_needs_no_question(self):
        disposition = {**envelope("coverage_disposition_ir", "1.0"),
                       "dispositions": [{
                           "obligation_id": "COB-1",
                           "requested_disposition": "not_applicable",
                           "rationale": "no such field",
                       }]}
        self.assertEqual(
            self.validate(disposition, "coverage-disposition-ir.schema.json"), []
        )

    def test_review_obligations_schema(self):
        data = {**envelope("review_obligations", "1.0"), "obligations": [{
            "obligation_id": "COB-REV-1",
            "family": "boundary",
            "coverage_item": "min_outside",
            "target": {"type": "requirement", "id": "REQ-1", "field": "amount"},
            "required_evidence": [
                {"field": "boundary_value", "match": "equals"},
            ],
            "source_refs": [{"document": "PRD-1", "section": "3.2"}],
            "rationale": "评审员独立推导的最小值外侧边界",
        }]}
        self.assertEqual(self.validate(data, "review-obligations.schema.json"), [])

    def test_review_obligation_requires_rationale(self):
        data = {**envelope("review_obligations", "1.0"), "obligations": [{
            "obligation_id": "COB-REV-1",
            "family": "boundary",
            "coverage_item": "min_outside",
            "target": {"type": "requirement", "id": "REQ-1"},
            "required_evidence": [{"field": "boundary_value"}],
            "source_refs": [{"document": "PRD-1"}],
        }]}
        errors = self.validate(data, "review-obligations.schema.json")
        self.assertTrue(any("rationale" in e for e in errors))

    def test_single_waiver_artifact_valid(self):
        data = {**envelope("coverage_waiver", "1.0"), **waiver_fields()}
        self.assertEqual(self.validate(data, "coverage-waiver.schema.json"), [])

    def test_waiver_envelope_list_valid(self):
        data = {
            **envelope("coverage_waiver", "1.0"),
            "waivers": [waiver_fields()],
        }
        self.assertEqual(self.validate(data, "coverage-waiver.schema.json"), [])

    def test_waiver_requires_residual_owner(self):
        fields = waiver_fields()
        fields["residual_risk_owner"] = ""
        data = {**envelope("coverage_waiver", "1.0"), **fields}
        errors = self.validate(data, "coverage-waiver.schema.json")
        self.assertTrue(any("residual_risk_owner" in e for e in errors))

    def test_waiver_requires_compensating_verification(self):
        fields = waiver_fields()
        fields["compensating_verification"] = []
        data = {**envelope("coverage_waiver", "1.0"), **fields}
        errors = self.validate(data, "coverage-waiver.schema.json")
        self.assertTrue(any("compensating_verification" in e for e in errors))

    def test_waiver_compensating_verification_needs_ref_or_schedule(self):
        fields = waiver_fields()
        fields["compensating_verification"] = [{
            "type": "contract_test",
            "description": "no evidence or schedule",
        }]
        data = {**envelope("coverage_waiver", "1.0"), **fields}
        errors = self.validate(data, "coverage-waiver.schema.json")
        self.assertTrue(any("不满足组合约束" in e for e in errors))

    def test_waiver_requires_approved_by_and_ledger_digest(self):
        fields = waiver_fields()
        del fields["approved_by"]
        del fields["ledger_digest"]
        data = {**envelope("coverage_waiver", "1.0"), **fields}
        errors = self.validate(data, "coverage-waiver.schema.json")
        self.assertTrue(any("approved_by" in e for e in errors))
        self.assertTrue(any("ledger_digest" in e for e in errors))

    def test_new_artifact_types_registered(self):
        self.assertEqual(
            schema_for_artifact("coverage_disposition_ir", SCHEMAS).name,
            "coverage-disposition-ir.schema.json",
        )
        self.assertEqual(
            schema_for_artifact("coverage_waiver", SCHEMAS).name,
            "coverage-waiver.schema.json",
        )
        self.assertEqual(
            schema_for_artifact("review_obligations", SCHEMAS).name,
            "review-obligations.schema.json",
        )


if __name__ == "__main__":
    unittest.main()
