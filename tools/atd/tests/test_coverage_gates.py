"""G3–G5 覆盖义务门禁测试。"""
import os
import unittest
from unittest import mock

from tools.atd.gate import check_gate
from tools.atd.waiver import create_waiver


def artifacts(obligation_status="uncovered", case_evidence=True, waiver=None):
    ledger = {"obligations": [{
        "obligation_id": "COB-1", "family": "boundary",
        "coverage_item": "min", "risk_level": "CRITICAL",
        "status": obligation_status,
        "required_evidence": [{"field": "boundary_value", "match": "equals"}],
        "expected_values": {"boundary_value": 200},
        "covered_by": {"test_point_ids": ["TP-1"], "test_case_ids": ["TC-1"]},
    }], "summary": {}, "gaps": []}
    case = {
        "case_id": "TC-1", "objective": "o",
        "coverage_obligation_ids": ["COB-1"],
        "coverage_evidence": (
            [{"obligation_id": "COB-1", "boundary_value": 200}]
            if case_evidence else []
        ),
        "expected_results": ["ok"], "preconditions": ["p"],
        "test_data": [{"amount": 200}], "steps": ["s"],
        "requirement_ids": ["REQ-1"], "test_point_ids": ["TP-1"],
        "source_refs": [{"document": "PRD-1"}],
        "postconditions": ["none"], "environment": ["test"],
        "pass_fail_criteria": ["accepted"], "quality_self_check": {},
        "version": 1, "change_status": "NEW", "status": "draft",
        "module": "order", "priority": "P0", "test_type": "boundary",
        "design_method": "boundary-value",
    }
    data = {
        "coverage_obligation_ir": ledger,
        "requirement_ir": {"requirements": [{"id": "REQ-1", "priority": "P0"}]},
        "test_point_ir": {"test_points": [{
            "id": "TP-1", "requirement_ids": ["REQ-1"],
            "coverage_obligation_ids": ["COB-1"],
            "coverage_evidence": [{"obligation_id": "COB-1",
                                   "boundary_value": 200}],
        }]},
        "test_case_ir": {"test_cases": [case]},
        "review_report": {
            "verdict": "pass", "review_status": "complete",
            "blockers": [], "score": 95, "coverage_review": {},
        },
    }
    if waiver:
        data["coverage_waiver"] = {"waivers": [waiver]}
    return data


def waiver_request(risk="HIGH", **overrides):
    data = {
        "waiver_id": "WVR-1",
        "obligation_id": "COB-1",
        "risk_level": risk,
        "reason_code": "environment_unavailable",
        "rationale": "no env",
        "residual_risk": "timeout unverified",
        "residual_risk_owner": "owner@example.com",
        "compensating_verification": [{
            "type": "contract_test",
            "description": "mapping",
            "evidence_ref": "TC-1",
        }],
        "remediation_plan": {
            "description": "add env", "target_date": "2027-01-01",
        },
        "approved_by": ["qa@example.com"],
        "approved_at": "2026-12-04T10:00:00Z",
        "expires_at": "2027-01-03T10:00:00Z",
    }
    data.update(overrides)
    return data


def critical_request(**overrides):
    return waiver_request(
        "CRITICAL",
        approved_by=["qa@example.com", "release@example.com"],
        expires_at="2026-12-18T10:00:00Z",
        **overrides,
    )


def seal_g5(data):
    data["coverage_obligation_ir"]["summary"] = {
        "total": 1, "covered": 1,
    }
    data["coverage_obligation_ir"]["content_hash"] = "sha256:" + "a" * 64
    return data


class CoverageGateTest(unittest.TestCase):
    def test_g3_blocks_uncovered_obligation(self):
        result = check_gate("G3", artifacts("uncovered"))
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("COB-1" in b for b in result["blockers"]))

    def test_g3_accepts_point_covered(self):
        result = check_gate("G3", artifacts("point_covered"))
        self.assertEqual(result["status"], "pass", result["blockers"])

    def test_g3_blocks_stale_obligation(self):
        result = check_gate("G3", artifacts("stale"))
        self.assertEqual(result["status"], "fail")

    def test_g3_blocks_unknown_obligation_reference(self):
        data = artifacts("point_covered")
        data["test_point_ir"]["test_points"][0]["coverage_obligation_ids"] = [
            "COB-UNKNOWN"
        ]
        result = check_gate("G3", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("COB-UNKNOWN" in b for b in result["blockers"]))

    def test_g3_enforces_declared_point_target(self):
        data = artifacts("point_covered")
        data["coverage_obligation_ir"]["obligations"].append({
            "obligation_id": "COB-LOW", "family": "requirement",
            "coverage_item": "requirement", "risk_level": "LOW",
            "status": "uncovered",
        })
        data["strategy_ir"] = {
            "coverage_targets": {"point_obligation_coverage_min": 1.0}
        }
        result = check_gate("G3", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("点级覆盖率" in b for b in result["blockers"]))

    def test_g4_blocks_covered_without_evidence(self):
        result = check_gate("G4", artifacts("covered", case_evidence=False))
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("COB-1" in b for b in result["blockers"]))

    def test_g4_accepts_covered_with_evidence(self):
        result = check_gate("G4", artifacts("covered", case_evidence=True))
        self.assertEqual(result["status"], "pass", result["blockers"])

    def test_g4_blocks_pending_high_risk(self):
        data = artifacts("pending")
        data["test_point_ir"]["test_points"][0]["coverage_evidence"] = []
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")

    def test_g4_warns_medium_pending(self):
        data = artifacts("pending")
        data["coverage_obligation_ir"]["obligations"][0]["risk_level"] = "MEDIUM"
        data["test_point_ir"]["test_points"][0]["coverage_evidence"] = []
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "pass", result["blockers"])
        self.assertTrue(any("残余风险" in w for w in result["warnings"]))

    def test_g4_requires_confirmation_for_low_na(self):
        data = artifacts("not_applicable_proposed")
        data["coverage_obligation_ir"]["obligations"][0]["risk_level"] = "LOW"
        data["test_point_ir"]["test_points"][0]["coverage_evidence"] = []
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        data["coverage_disposition_ir"] = {"dispositions": [{
            "obligation_id": "COB-1",
            "requested_disposition": "not_applicable",
            "rationale": "not used",
        }]}
        self.assertEqual(check_gate("G4", data)["status"], "fail")
        data["coverage_disposition_ir"]["dispositions"][0]["reviewer_confirmed"] = True
        self.assertEqual(
            check_gate("G4", data)["status"], "pass",
            check_gate("G4", data)["blockers"],
        )

    def test_g4_accepts_high_na_with_verified_waiver(self):
        data = artifacts("pending")
        data["test_point_ir"]["test_points"][0]["coverage_evidence"] = []
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        waiver = create_waiver(
            critical_request(), data["coverage_obligation_ir"], key="k"
        )
        data["coverage_waiver"] = {"waivers": [waiver]}
        with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
            result = check_gate("G4", data)
        self.assertEqual(result["status"], "pass", result["blockers"])

    def test_g4_blocks_unverified_waiver(self):
        data = artifacts("pending")
        data["test_point_ir"]["test_points"][0]["coverage_evidence"] = []
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        waiver = create_waiver(
            critical_request(), data["coverage_obligation_ir"], key="k"
        )
        data["coverage_waiver"] = {"waivers": [waiver]}
        env = {
            key: value for key, value in os.environ.items()
            if key != "ATD_LEDGER_KEY"
        }
        with mock.patch.dict(os.environ, env, clear=True):
            result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")

    def test_g4_blocks_undispositioned_reviewer_obligation(self):
        data = artifacts("covered")
        data["coverage_obligation_ir"]["obligations"].append({
            "obligation_id": "COB-REV-1",
            "origin": "reviewer",
            "family": "boundary",
            "coverage_item": "max",
            "target": {"type": "requirement", "id": "REQ-1"},
            "risk_level": "HIGH",
            "required_evidence": [],
            "source_refs": [{"document": "review"}],
            "status": "uncovered",
        })
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("COB-REV-1" in b for b in result["blockers"]))

    def test_g4_requires_coverage_review_section(self):
        data = artifacts("covered")
        del data["review_report"]["coverage_review"]
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("coverage_review" in b for b in result["blockers"]))

    def test_g3_legacy_v1_skips_coverage_checks(self):
        data = artifacts("uncovered")
        data["test_case_ir"]["schema_version"] = "1.0"
        result = check_gate("G3", data)
        self.assertEqual(result["status"], "pass", result["blockers"])

    def test_g5_accepts_closed_sealed_ledger(self):
        data = seal_g5(artifacts("covered"))
        result = check_gate("G5", data)
        self.assertEqual(result["status"], "pass", result["blockers"])

    def test_g5_blocks_uncovered_and_stale(self):
        self.assertEqual(
            check_gate("G5", seal_g5(artifacts("uncovered")))["status"], "fail"
        )
        self.assertEqual(
            check_gate("G5", seal_g5(artifacts("stale")))["status"], "fail"
        )

    def test_g5_blocks_unsealed_ledger(self):
        data = seal_g5(artifacts("covered"))
        del data["coverage_obligation_ir"]["content_hash"]
        self.assertEqual(check_gate("G5", data)["status"], "fail")

    def test_g5_blocks_expired_waiver(self):
        data = artifacts("covered")
        data["coverage_obligation_ir"]["obligations"][0]["risk_level"] = "HIGH"
        data["coverage_obligation_ir"]["obligations"][0]["status"] = "waived"
        waiver = create_waiver(
            waiver_request(
                approved_at="2020-01-01T00:00:00Z",
                expires_at="2020-01-15T00:00:00Z",
            ),
            data["coverage_obligation_ir"],
            key="k",
            now="2020-01-01T00:00:00Z",
        )
        data["coverage_waiver"] = {"waivers": [waiver]}
        seal_g5(data)
        with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
            result = check_gate("G5", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("过期" in b for b in result["blockers"]))

    def test_g5_critical_waiver_requires_release_signoff(self):
        data = artifacts("covered")
        data["coverage_obligation_ir"]["obligations"][0]["status"] = "waived"
        waiver = create_waiver(
            critical_request(), data["coverage_obligation_ir"], key="k"
        )
        data["coverage_waiver"] = {"waivers": [waiver]}
        seal_g5(data)
        with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
            result = check_gate("G5", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("release_signoff" in b for b in result["blockers"]))

        signed = create_waiver(
            critical_request(release_signoff={
                "approved_by": "release-lead@example.com",
            }),
            data["coverage_obligation_ir"],
            key="k",
        )
        data["coverage_waiver"] = {"waivers": [signed]}
        with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
            result = check_gate("G5", data)
        self.assertEqual(result["status"], "pass", result["blockers"])


if __name__ == "__main__":
    unittest.main()
