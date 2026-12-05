"""G3–G5 覆盖义务门禁测试。"""
import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from tools.atd.gate import check_gate
from tools.atd.lifecycle import seal_artifact
from tools.atd.waiver import create_waiver

_NOW = datetime.now(timezone.utc).replace(microsecond=0)


def ts(days: int) -> str:
    return (_NOW + timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")


APPROVED_AT = ts(0)


def review_manifest(**overrides):
    data = {
        "artifact_type": "review_input_manifest",
        "files": [{
            "path": "artifacts/requirement-ir.json",
            "artifact_type": "requirement_ir",
            "sha256": "sha256:" + "1" * 64,
        }],
        "allowed": ["requirement_ir"],
        "excluded": [],
        "excluded_files": [],
        "excluded_types": [],
    }
    data.update(overrides)
    seal_artifact(data)
    return data


def artifacts(obligation_status="uncovered", case_evidence=True):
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
        "review_input_manifest": review_manifest(),
        "review_obligations": {
            "artifact_type": "review_obligations",
            "obligations": [],
            "merged_at": "2026-12-05T00:00:00Z",
            "merge_audit": "review_obligations_merged",
        },
    }
    seal_artifact(ledger)
    return data


def reseal(data):
    seal_artifact(data["coverage_obligation_ir"])
    return data


def seal_g5(data):
    data["coverage_obligation_ir"]["summary"] = {
        "total": 1, "covered": 1,
    }
    return reseal(data)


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
            "description": "add env", "target_date": ts(60),
        },
        "approved_by": ["qa@example.com"],
        "approved_at": APPROVED_AT,
        "expires_at": ts(30),
    }
    data.update(overrides)
    return data


def critical_request(**overrides):
    return waiver_request(
        "CRITICAL",
        approved_by=["qa@example.com", "release@example.com"],
        expires_at=ts(14),
        **overrides,
    )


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

    def test_g3_blocks_point_evidence_mismatch(self):
        data = artifacts("point_covered")
        data["test_point_ir"]["test_points"][0]["coverage_evidence"][0][
            "boundary_value"
        ] = 999
        result = check_gate("G3", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("测试点证据" in b for b in result["blockers"]))

    def test_g3_enforces_declared_point_target(self):
        data = artifacts("point_covered")
        data["coverage_obligation_ir"]["obligations"].append({
            "obligation_id": "COB-LOW", "family": "requirement",
            "coverage_item": "requirement", "risk_level": "LOW",
            "status": "uncovered",
        })
        reseal(data)
        data["strategy_ir"] = {
            "coverage_targets": {"point_obligation_coverage_min": 1.0}
        }
        result = check_gate("G3", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("点级覆盖率" in b for b in result["blockers"]))

    def test_g3_blocks_tampered_ledger(self):
        data = artifacts("point_covered")
        data["coverage_obligation_ir"]["obligations"][0]["status"] = "covered"
        result = check_gate("G3", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(
            any("封存校验失败" in b for b in result["blockers"])
        )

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
        reseal(data)
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "pass", result["blockers"])
        self.assertTrue(any("残余风险" in w for w in result["warnings"]))

    def _low_na(self, **disposition_extra):
        data = artifacts("not_applicable_proposed")
        data["coverage_obligation_ir"]["obligations"][0]["risk_level"] = "LOW"
        data["test_point_ir"]["test_points"][0]["coverage_evidence"] = []
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        reseal(data)
        data["coverage_disposition_ir"] = {"dispositions": [{
            "obligation_id": "COB-1",
            "requested_disposition": "not_applicable",
            "rationale": "not used",
            **disposition_extra,
        }]}
        return data

    def test_g4_requires_confirmation_for_low_na(self):
        self.assertEqual(check_gate("G4", self._low_na())["status"], "fail")
        confirmed = self._low_na(reviewer_confirmed=True)
        self.assertEqual(
            check_gate("G4", confirmed)["status"], "pass",
            check_gate("G4", confirmed)["blockers"],
        )

    def test_g4_rejects_falsy_confirmation_fields(self):
        for extra in ({"confirmed_by": False}, {"reviewer": 0}):
            with self.subTest(extra=extra):
                result = check_gate("G4", self._low_na(**extra))
                self.assertEqual(result["status"], "fail")
        string_confirm = self._low_na(confirmed_by="reviewer@example.com")
        self.assertEqual(
            check_gate("G4", string_confirm)["status"], "pass",
            check_gate("G4", string_confirm)["blockers"],
        )

    def test_g4_accepts_high_na_with_verified_waiver(self):
        data = artifacts("pending")
        data["test_point_ir"]["test_points"][0]["coverage_evidence"] = []
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        data["coverage_disposition_ir"] = {"dispositions": [{
            "obligation_id": "COB-1",
            "requested_disposition": "pending",
            "rationale": "environment unavailable",
        }]}
        waiver = create_waiver(
            critical_request(), data["coverage_obligation_ir"],
            key="k", now=APPROVED_AT,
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
            critical_request(), data["coverage_obligation_ir"],
            key="k", now=APPROVED_AT,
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
        reseal(data)
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("COB-REV-1" in b for b in result["blockers"]))

    def test_g4_requires_coverage_review_section(self):
        data = artifacts("covered")
        del data["review_report"]["coverage_review"]
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("coverage_review" in b for b in result["blockers"]))

    def test_g4_requires_review_input_manifest(self):
        data = artifacts("covered")
        del data["review_input_manifest"]
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("review-input-manifest" in b for b in result["blockers"]))

    def test_g4_blocks_manifest_with_excluded_artifact(self):
        data = artifacts("covered")
        data["review_input_manifest"] = review_manifest(files=[{
            "path": "artifacts/test-case-ir.json",
            "artifact_type": "test_case_ir",
            "sha256": "sha256:" + "2" * 64,
        }])
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("禁止产物" in b for b in result["blockers"]))

    def test_g4_blocks_manifest_entry_without_artifact_type(self):
        data = artifacts("covered")
        data["review_input_manifest"] = review_manifest(files=[{
            "path": "artifacts/test-case-ir.json",
            "sha256": "sha256:" + "2" * 64,
        }])
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(
            any("缺少 artifact_type" in b for b in result["blockers"])
        )

    def test_g4_blocks_tampered_review_manifest(self):
        data = artifacts("covered")
        data["review_input_manifest"]["files"][0]["sha256"] = (
            "sha256:" + "9" * 64
        )
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(
            any("评审输入清单封存校验失败" in b for b in result["blockers"])
        )

    def test_g4_blocks_tampered_ledger(self):
        data = artifacts("covered")
        data["coverage_obligation_ir"]["obligations"][0]["risk_level"] = "LOW"
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(
            any("封存校验失败" in b for b in result["blockers"])
        )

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
        uncovered = artifacts("uncovered")
        uncovered["test_point_ir"]["test_points"][0]["coverage_evidence"] = []
        uncovered["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        self.assertEqual(
            check_gate("G5", seal_g5(uncovered))["status"], "fail"
        )
        self.assertEqual(
            check_gate("G5", seal_g5(artifacts("stale")))["status"], "fail"
        )

    def test_g5_blocks_tampered_ledger(self):
        data = seal_g5(artifacts("covered"))
        data["coverage_obligation_ir"]["obligations"][0]["status"] = "uncovered"
        result = check_gate("G5", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(
            any("封存校验失败" in b for b in result["blockers"])
        )

    def test_g5_blocks_expired_waiver(self):
        data = artifacts("covered")
        data["coverage_obligation_ir"]["obligations"][0]["risk_level"] = "HIGH"
        data["coverage_obligation_ir"]["obligations"][0]["status"] = "waived"
        seal_g5(data)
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
        with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
            result = check_gate("G5", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("过期" in b for b in result["blockers"]))

    def test_g5_accepts_valid_waiver_for_raw_uncovered(self):
        data = artifacts("uncovered")
        data["test_point_ir"]["test_points"][0]["coverage_evidence"] = []
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        data["coverage_disposition_ir"] = {"dispositions": [{
            "obligation_id": "COB-1",
            "requested_disposition": "pending",
            "rationale": "environment unavailable",
        }]}
        seal_g5(data)
        waiver = create_waiver(
            critical_request(release_signoff={
                "approved_by": "release-lead@example.com",
            }),
            data["coverage_obligation_ir"],
            key="k", now=APPROVED_AT,
        )
        data["coverage_waiver"] = {"waivers": [waiver]}
        with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
            result = check_gate("G5", data)
        self.assertEqual(result["status"], "pass", result["blockers"])

        without = {
            key: value for key, value in data.items()
            if key != "coverage_waiver"
        }
        with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
            self.assertEqual(check_gate("G5", without)["status"], "fail")

    def test_g5_fails_closed_when_key_missing_for_waiver(self):
        data = artifacts("uncovered")
        data["test_point_ir"]["test_points"][0]["coverage_evidence"] = []
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        seal_g5(data)
        waiver = create_waiver(
            critical_request(release_signoff={
                "approved_by": "release-lead@example.com",
            }),
            data["coverage_obligation_ir"],
            key="k", now=APPROVED_AT,
        )
        data["coverage_waiver"] = {"waivers": [waiver]}
        env = {
            key: value for key, value in os.environ.items()
            if key != "ATD_LEDGER_KEY"
        }
        with mock.patch.dict(os.environ, env, clear=True):
            result = check_gate("G5", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("ATD_LEDGER_KEY" in b for b in result["blockers"]))

    def test_g5_critical_waiver_requires_release_signoff(self):
        data = artifacts("covered")
        data["coverage_obligation_ir"]["obligations"][0]["status"] = "waived"
        seal_g5(data)
        waiver = create_waiver(
            critical_request(), data["coverage_obligation_ir"],
            key="k", now=APPROVED_AT,
        )
        data["coverage_waiver"] = {"waivers": [waiver]}
        with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
            result = check_gate("G5", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("release_signoff" in b for b in result["blockers"]))

        for junk in (False, 0, {"approved_by": False}):
            with self.subTest(junk=junk):
                signed = create_waiver(
                    critical_request(release_signoff=junk),
                    data["coverage_obligation_ir"],
                    key="k", now=APPROVED_AT,
                )
                data["coverage_waiver"] = {"waivers": [signed]}
                with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
                    result = check_gate("G5", data)
                self.assertEqual(result["status"], "fail")

        signed = create_waiver(
            critical_request(release_signoff={
                "approved_by": "release-lead@example.com",
            }),
            data["coverage_obligation_ir"],
            key="k", now=APPROVED_AT,
        )
        data["coverage_waiver"] = {"waivers": [signed]}
        with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
            result = check_gate("G5", data)
        self.assertEqual(result["status"], "pass", result["blockers"])


    def test_obligation_profile_activates_v2_for_schema_1_cases(self):
        data = artifacts(obligation_status="uncovered")
        data["test_case_ir"]["schema_version"] = "1.0"
        data["run"] = {"coverage_profile": "obligation-v1"}

        result = check_gate("G3", data)

        self.assertEqual(result["status"], "fail", result["blockers"])
        self.assertTrue(
            any("仍未覆盖" in blocker for blocker in result["blockers"]),
            result["blockers"],
        )

    def test_legacy_profile_skips_v2_even_with_ledger(self):
        data = artifacts(obligation_status="uncovered")
        data["run"] = {"coverage_profile": "legacy"}

        result = check_gate("G3", data)

        self.assertEqual(result["status"], "pass", result["blockers"])

    def test_unknown_profile_fails_closed_with_ledger(self):
        data = artifacts(obligation_status="uncovered")
        data["test_case_ir"]["schema_version"] = "1.0"
        data["run"] = {"coverage_profile": "obligation-v2"}

        result = check_gate("G3", data)

        self.assertEqual(result["status"], "fail", result["blockers"])
        self.assertTrue(
            any("仍未覆盖" in blocker for blocker in result["blockers"]),
            result["blockers"],
        )


if __name__ == "__main__":
    unittest.main()


class ReviewObligationArtifactTest(unittest.TestCase):
    def test_g4_requires_review_obligations_artifact(self):
        data = artifacts("covered")
        del data["review_obligations"]
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("review-obligations" in b for b in result["blockers"]))

    def test_g4_requires_merge_audit_marker(self):
        data = artifacts("covered")
        data["review_obligations"].pop("merged_at")
        data["review_obligations"].pop("merge_audit")
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("review_obligations_merged" in b for b in result["blockers"]))

    def test_g4_requires_prior_disposition_for_waiver(self):
        data = artifacts("pending")
        data["test_point_ir"]["test_points"][0]["coverage_evidence"] = []
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        waiver = create_waiver(
            critical_request(), data["coverage_obligation_ir"],
            key="k", now=APPROVED_AT,
        )
        data["coverage_waiver"] = {"waivers": [waiver]}
        with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
            result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(
            any("先前 N/A/pending 处置" in b for b in result["blockers"]),
            result["blockers"],
        )


class PointCoveredGateTest(unittest.TestCase):
    def test_g4_blocks_point_covered_at_medium(self):
        data = artifacts("point_covered")
        data["coverage_obligation_ir"]["obligations"][0]["risk_level"] = "MEDIUM"
        # 只保留点级证据，避免 reconcile 升级为 covered。
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        reseal(data)
        result = check_gate("G4", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(
            any("点级覆盖" in b for b in result["blockers"]),
            result["blockers"],
        )

    def test_g5_blocks_point_covered(self):
        data = artifacts("point_covered")
        data["coverage_obligation_ir"]["obligations"][0]["risk_level"] = "LOW"
        data["test_case_ir"]["test_cases"][0]["coverage_evidence"] = []
        seal_g5(data)
        result = check_gate("G5", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(
            any("point_covered" in b for b in result["blockers"]),
            result["blockers"],
        )


class G1G2SpecTest(unittest.TestCase):
    def _profile(self, data):
        data["run"] = {"coverage_profile": "obligation-v1"}
        return data

    def _requirement(self, **extra):
        base = {
            "id": "REQ-1", "title": "t", "description": "d",
            "type": "functional", "priority": "P0",
            "acceptance_criteria": ["ok"],
            "source_refs": [{"document": "PRD-1"}],
            "trust_level": "explicit_requirement", "confidence": 1.0,
            "status": "active",
        }
        base.update(extra)
        return base

    def test_g1_blocks_p0_without_structured_facts_or_pending_info(self):
        data = self._profile({
            "requirement_ir": {"requirements": [self._requirement()]},
        })
        result = check_gate("G1", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("pending_info" in b for b in result["blockers"]))

    def test_g1_accepts_pending_info(self):
        data = self._profile({
            "requirement_ir": {"requirements": [
                self._requirement(pending_info=["需要产品补充阈值"])
            ]},
        })
        self.assertEqual(check_gate("G1", data)["status"], "pass")

    def test_g1_accepts_structured_facts(self):
        data = self._profile({
            "requirement_ir": {"requirements": [
                self._requirement(boundaries=[{"field": "amount", "min": 1}])
            ]},
        })
        self.assertEqual(check_gate("G1", data)["status"], "pass")

    def _strategy(self, **extra):
        base = {
            "scope": {"in_scope": ["x"]},
            "objectives": ["verify"],
            "risk_level": "HIGH",
            "methods": [{
                "name": "boundary-value",
                "rationale": "r",
                "risks_covered": ["RISK-1"],
            }],
            "test_dimensions": ["boundary"],
            "coverage_targets": {"requirements": "100%"},
            "inapplicable_methods": [],
        }
        base.update(extra)
        return base

    def test_g2_requires_family_and_risk_tier_targets(self):
        data = self._profile({"strategy_ir": self._strategy()})
        result = check_gate("G2", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("coverage_targets" in b for b in result["blockers"]))

    def test_g2_accepts_declared_family_and_method(self):
        data = self._profile({"strategy_ir": self._strategy(
            coverage_targets={
                "requirements": "100%",
                "families": {"boundary": {"HIGH": "100%"}},
                "risk_tiers": {"HIGH": "100%"},
            }
        )})
        self.assertEqual(
            check_gate("G2", data)["status"], "pass",
            check_gate("G2", data)["blockers"],
        )

    def test_g2_blocks_dimension_without_method_or_target(self):
        data = self._profile({"strategy_ir": self._strategy(
            test_dimensions=["boundary", "state"],
            coverage_targets={
                "requirements": "100%",
                "families": {"boundary": {"HIGH": "100%"}},
                "risk_tiers": {"HIGH": "100%"},
            },
        )})
        result = check_gate("G2", data)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("state" in b for b in result["blockers"]))


class WaiverSupersessionTest(unittest.TestCase):
    def test_covered_obligation_supersedes_lingering_waiver(self):
        data = artifacts("covered")
        data["run"] = {"coverage_profile": "obligation-v1"}
        waiver = create_waiver(
            critical_request(), data["coverage_obligation_ir"],
            key="k", now=APPROVED_AT,
        )
        data["coverage_waiver"] = {"waivers": [waiver]}
        with mock.patch.dict(os.environ, {"ATD_LEDGER_KEY": "k"}):
            result = check_gate("G4", data)
        self.assertEqual(result["status"], "pass", result["blockers"])
