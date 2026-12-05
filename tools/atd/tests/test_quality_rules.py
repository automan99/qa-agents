"""用例质量、可追溯性、治理规则（QA-CASE/QA-TRACE/QA-GOV）测试。"""
import tempfile
import unittest
from pathlib import Path

import yaml

from tools.atd.rules import (
    VALIDATORS,
    check_rule_compliance,
    load_rules,
    validate_rules,
)

ROOT = Path(__file__).resolve().parents[3]


def rule(rule_id, validations, **extra):
    return {"id": rule_id, "validation": validations, "type": "mandatory", **extra}


def v2_case(case_id="TC-1", **overrides):
    data = {
        "case_id": case_id,
        "objective": "验证金额低于最小值时订单被拒绝",
        "preconditions": ["已登录用户"],
        "test_data": [{"amount": 0, "currency": "CNY"}],
        "steps": ["提交金额为 0 的订单"],
        "expected_results": ["HTTP 400，error_code=ERR-AMOUNT-MIN"],
        "postconditions": ["订单未创建"],
        "environment": ["API v1"],
        "pass_fail_criteria": ["HTTP 400", "error_code=ERR-AMOUNT-MIN"],
        "priority": "P0",
        "requirement_ids": ["REQ-ORDER-001"],
        "source_refs": [{"document": "PRD-1", "section": "3.2"}],
        "coverage_obligation_ids": ["COB-1"],
        "coverage_evidence": [{
            "obligation_id": "COB-1",
            "expected_outcome": "HTTP 400",
            "source_refs": [{"document": "PRD-1", "section": "3.2"}],
        }],
        "quality_self_check": {
            name: {"status": "pass", "note": "ok"}
            for name in (
                "correctness", "feasibility", "necessity",
                "understandability", "traceability", "consistency",
                "precision", "completeness", "conciseness",
            )
        },
    }
    data.update(overrides)
    return data


def case_artifacts(*cases, **extra):
    data = {
        "test_case_ir": {"schema_version": "2.0", "test_cases": list(cases)},
    }
    data.update(extra)
    return data


def waiver(**overrides):
    data = {
        "waiver_id": "WVR-1",
        "obligation_id": "COB-1",
        "risk_level": "HIGH",
        "reason_code": "environment_unavailable",
        "rationale": "environment missing",
        "residual_risk": "timeout unverified",
        "residual_risk_owner": "oncall@example.com",
        "compensating_verification": [{
            "type": "contract_test",
            "description": "timeout mapping",
            "evidence_ref": "TC-1",
        }],
        "remediation_plan": {"description": "add env", "target_date": "2027-01-01"},
        "approved_by": ["qa-lead@example.com"],
        "approved_at": "2026-12-04T10:00:00Z",
        "expires_at": "2099-01-01T00:00:00Z",
        "ledger_digest": "sha256:abc",
        "signature": "hmac-sha256:0123abcd",
    }
    data.update(overrides)
    return data


def waiver_artifacts(*waivers):
    return {"coverage_waiver": {"waivers": list(waivers)}}


def check(rule_id, validation, artifacts_dict, **rule_extra):
    return check_rule_compliance(
        rule(rule_id, [validation], **rule_extra), artifacts_dict
    )


class QualityRulesTest(unittest.TestCase):
    # -- 简报中的四条失败测试 ------------------------------------------------
    def test_vague_term_without_value_blocks(self):
        errors = check_rule_compliance(
            rule("QA-CASE-103", ["precision_no_vague_terms"]),
            {"test_case_ir": {"test_cases": [{
                "case_id": "TC-1",
                "steps": ["输入合适的金额"],
                "test_data": [{"note": "valid data"}],
            }]}},
        )
        self.assertTrue(any("TC-1" in e for e in errors))

    def test_iso_fields_required(self):
        errors = check_rule_compliance(
            rule("QA-CASE-101", ["iso29119_fields_present"]),
            {"test_case_ir": {
                "schema_version": "2.0",
                "test_cases": [{"case_id": "TC-1"}],
            }},
        )
        self.assertGreaterEqual(len(errors), 1)

    def test_mandatory_rule_cannot_be_disabled(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "global").mkdir()
            (root / "global" / "QA-X.yaml").write_text(
                yaml.safe_dump({
                    "id": "QA-X", "name": "X", "scope": "global",
                    "type": "mandatory", "priority": 1,
                    "instruction": ["x"], "enabled": False,
                }),
                encoding="utf-8",
            )
            errors = check_rule_compliance(
                rule("QA-GOV-001", ["mandatory_rule_not_disabled"],
                     rules_root=str(root)),
                {},
            )
            self.assertTrue(errors)

    def test_critical_waiver_needs_two_approvers(self):
        errors = check_rule_compliance(
            rule("QA-GOV-006", ["critical_waiver_two_approvers"]),
            {"coverage_waiver": {"waivers": [{
                "obligation_id": "COB-1", "risk_level": "CRITICAL",
                "approved_by": ["a"],
            }]}},
        )
        self.assertTrue(any("COB-1" in e for e in errors))

    # -- QA-CASE-101 / 102 ---------------------------------------------------
    def test_complete_v2_case_passes_iso_and_objective(self):
        data = case_artifacts(v2_case())
        self.assertEqual(
            check("QA-CASE-101", "iso29119_fields_present", data), []
        )
        self.assertEqual(
            check("QA-CASE-102", "objective_traceable", data), []
        )

    def test_objective_must_be_traceable(self):
        case = v2_case(
            requirement_ids=[], source_refs=[], coverage_obligation_ids=[]
        )
        errors = check(
            "QA-CASE-102", "objective_traceable", case_artifacts(case)
        )
        self.assertTrue(any("TC-1" in e for e in errors))

    # -- QA-CASE-103 / 104 ---------------------------------------------------
    def test_vague_term_with_concrete_value_passes(self):
        case = {
            "case_id": "TC-1",
            "steps": ["正常返回 HTTP 200"],
            "test_data": [{"amount": 0}],
        }
        self.assertEqual(
            check("QA-CASE-103", "precision_no_vague_terms",
                  {"test_case_ir": {"test_cases": [case]}}),
            [],
        )

    def test_expected_result_must_be_verifiable(self):
        bad = {"case_id": "TC-1", "expected_results": ["系统正常工作"]}
        errors = check(
            "QA-CASE-104", "expected_results_verifiable",
            {"test_case_ir": {"test_cases": [bad]}},
        )
        self.assertTrue(any("TC-1" in e for e in errors))
        good = {
            "case_id": "TC-1",
            "expected_results": ["订单未创建", "HTTP 400"],
        }
        self.assertEqual(
            check("QA-CASE-104", "expected_results_verifiable",
                  {"test_case_ir": {"test_cases": [good]}}),
            [],
        )

    # -- QA-CASE-105..109 ----------------------------------------------------
    def test_test_data_must_be_specific(self):
        bad = v2_case(test_data=[{"note": "some data"}])
        errors = check(
            "QA-CASE-105", "test_data_specific", case_artifacts(bad)
        )
        self.assertTrue(any("TC-1" in e for e in errors))
        self.assertEqual(
            check("QA-CASE-105", "test_data_specific",
                  case_artifacts(v2_case())),
            [],
        )

    def test_precision_checks_test_data_even_when_steps_are_concrete(self):
        case = {
            "case_id": "TC-1",
            "steps": ["提交订单"],
            "test_data": [{"note": "valid data"}],
        }
        errors = check(
            "QA-CASE-103", "precision_no_vague_terms",
            {"test_case_ir": {"schema_version": "2.0",
                              "test_cases": [case]}},
        )
        self.assertTrue(any("TC-1" in e for e in errors))

    def test_precision_accepts_vague_word_with_concrete_test_value(self):
        case = {
            "case_id": "TC-1",
            "steps": ["提交订单"],
            "test_data": [{"note": "valid data", "amount": 0}],
        }
        self.assertEqual(
            check("QA-CASE-103", "precision_no_vague_terms",
                  {"test_case_ir": {"schema_version": "2.0",
                                    "test_cases": [case]}}),
            [],
        )

    def test_preconditions_must_be_sufficient(self):
        bad = v2_case(preconditions=["环境已准备好"])
        errors = check(
            "QA-CASE-106", "preconditions_sufficient", case_artifacts(bad)
        )
        self.assertTrue(any("TC-1" in e for e in errors))
        self.assertEqual(
            check("QA-CASE-106", "preconditions_sufficient",
                  case_artifacts(v2_case())),
            [],
        )

    def test_environment_postconditions_and_pass_fail_required(self):
        bad = v2_case(
            environment=[], postconditions=[], pass_fail_criteria=[]
        )
        data = case_artifacts(bad)
        self.assertTrue(check("QA-CASE-107", "environment_present", data))
        self.assertTrue(
            check("QA-CASE-108", "postconditions_present", data)
        )
        self.assertTrue(
            check("QA-CASE-109", "pass_fail_criteria_present", data)
        )

    # -- QA-CASE-110 / 111 / 112 --------------------------------------------
    def test_duplicate_case_intent_blocks(self):
        first = v2_case("TC-1")
        second = v2_case("TC-2")
        errors = check(
            "QA-CASE-110", "case_intent_unique",
            case_artifacts(first, second),
        )
        self.assertTrue(any("TC-2" in e for e in errors))

    def test_declared_intent_hash_must_match_tool_hash(self):
        case = v2_case(intent_hash="not-the-tool-hash")
        errors = check(
            "QA-CASE-110", "case_intent_unique", case_artifacts(case)
        )
        self.assertTrue(any("intent_hash" in e for e in errors))

    def test_distinct_cases_have_unique_intent(self):
        first = v2_case("TC-1")
        second = v2_case(
            "TC-2",
            test_data=[{"amount": -1, "currency": "CNY"}],
            expected_results=["HTTP 400，error_code=ERR-AMOUNT-MIN"],
        )
        self.assertEqual(
            check("QA-CASE-110", "case_intent_unique",
                  case_artifacts(first, second)),
            [],
        )

    def test_too_many_steps_is_reported(self):
        case = v2_case(steps=[f"step {index}" for index in range(20)])
        errors = check(
            "QA-CASE-111", "case_conciseness",
            case_artifacts(case), max_steps=15,
        )
        self.assertTrue(any("TC-1" in e for e in errors))

    def test_nine_criteria_self_check_required(self):
        case = v2_case(quality_self_check={"correctness": {"status": "pass"}})
        errors = check(
            "QA-CASE-112", "nine_criteria_self_check", case_artifacts(case)
        )
        self.assertTrue(any("TC-1" in e for e in errors))
        self.assertEqual(
            check("QA-CASE-112", "nine_criteria_self_check",
                  case_artifacts(v2_case())),
            [],
        )

    # -- QA-TRACE-101..103 ---------------------------------------------------
    def test_obligation_traceability_rejects_unknown_id(self):
        ledger = {"coverage_obligation_ir": {
            "obligations": [{"obligation_id": "COB-1", "status": "covered"}]
        }}
        case = v2_case(coverage_obligation_ids=["COB-404"])
        data = {**case_artifacts(case), **ledger}
        errors = check("QA-TRACE-101", "obligation_traceability", data)
        self.assertTrue(any("COB-404" in e for e in errors))

    def test_risk_traceability_requires_obligation_ids(self):
        data = case_artifacts(v2_case())
        data["risk_ir"] = {"schema_version": "2.0", "risks": [{
            "id": "RISK-1", "description": "d", "category": "c",
            "level": "HIGH", "affected_requirements": ["REQ-ORDER-001"],
            "mitigation": "m",
        }]}
        errors = check("QA-TRACE-102", "risk_traceability", data)
        self.assertTrue(any("RISK-1" in e for e in errors))

    def test_coverage_evidence_needs_source_refs(self):
        case = v2_case(coverage_evidence=[{"obligation_id": "COB-1"}])
        errors = check(
            "QA-TRACE-103", "coverage_evidence_source_refs",
            case_artifacts(case),
        )
        self.assertTrue(any("COB-1" in e for e in errors))

    # -- legacy 保护 ---------------------------------------------------------
    def test_explicit_v1_version_skips_v2_only_validators(self):
        data = {
            "test_case_ir": {"schema_version": "1.0", "test_cases": [{
                "case_id": "TC-1", "steps": ["合适"], "test_data": [],
            }]},
        }
        for validation in (
            "iso29119_fields_present",
            "objective_traceable",
            "environment_present",
            "postconditions_present",
            "pass_fail_criteria_present",
            "nine_criteria_self_check",
            "obligation_traceability",
            "risk_traceability",
            "coverage_evidence_source_refs",
        ):
            self.assertEqual(
                check("QA-X", validation, data), [], msg=validation
            )

    def test_legacy_profile_skips_v2_only_but_keeps_v1_checks(self):
        data = {
            "coverage_profile": "legacy",
            "test_case_ir": {"test_cases": [{
                "case_id": "TC-1", "steps": ["输入合适的金额"],
                "test_data": [{"note": "valid data"}],
            }]},
        }
        self.assertEqual(
            check("QA-CASE-101", "iso29119_fields_present", data), []
        )
        self.assertTrue(
            check("QA-CASE-103", "precision_no_vague_terms", data)
        )

    def test_missing_schema_version_is_treated_as_legacy(self):
        data = {"test_case_ir": {"test_cases": [{
            "case_id": "TC-1", "steps": ["提交订单"],
        }]}}
        for validation in (
            "iso29119_fields_present",
            "objective_traceable",
            "environment_present",
            "postconditions_present",
            "pass_fail_criteria_present",
            "case_intent_unique",
            "nine_criteria_self_check",
            "obligation_traceability",
            "risk_traceability",
            "coverage_evidence_source_refs",
        ):
            self.assertEqual(
                check("QA-X", validation, data), [], msg=validation
            )
        # v1 兼容规则仍然执行。
        vague = {"test_case_ir": {"test_cases": [{
            "case_id": "TC-1", "steps": ["输入合适的金额"],
        }]}}
        self.assertTrue(
            check("QA-CASE-103", "precision_no_vague_terms", vague)
        )

    # -- QA-GOV-001 ----------------------------------------------------------
    def test_enabled_mandatory_rule_passes_scan(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "global").mkdir()
            (root / "global" / "QA-1.yaml").write_text(
                yaml.safe_dump({
                    "id": "QA-1", "name": "X", "scope": "global",
                    "type": "mandatory", "instruction": ["x"],
                    "enabled": True,
                }),
                encoding="utf-8",
            )
            self.assertEqual(
                check("QA-GOV-001", "mandatory_rule_not_disabled",
                      {}, rules_root=str(root)),
                [],
            )

    # -- QA-GOV-002..009 -----------------------------------------------------
    def test_complete_waiver_passes_structural_governance(self):
        data = waiver_artifacts(waiver())
        for validation in (
            "waiver_signature_valid",
            "waiver_requires_residual_owner",
            "waiver_requires_compensating_verification",
            "critical_waiver_two_approvers",
            "waiver_not_expired",
            "waiver_digest_matches",
            "waiver_separation_of_duties",
        ):
            self.assertEqual(
                check("QA-GOV-X", validation, data), [], msg=validation
            )

    def test_waiver_residual_owner_required(self):
        errors = check(
            "QA-GOV-004", "waiver_requires_residual_owner",
            waiver_artifacts(waiver(residual_risk_owner="")),
        )
        self.assertTrue(any("WVR-1" in e for e in errors))

    def test_waiver_compensating_verification_required(self):
        errors = check(
            "QA-GOV-005", "waiver_requires_compensating_verification",
            waiver_artifacts(waiver(compensating_verification=[])),
        )
        self.assertTrue(any("WVR-1" in e for e in errors))

    def test_critical_waiver_accepts_two_distinct_approvers(self):
        self.assertEqual(
            check("QA-GOV-006", "critical_waiver_two_approvers",
                  waiver_artifacts(waiver(
                      risk_level="CRITICAL",
                      approved_by=["qa@example.com", "release@example.com"],
                  ))),
            [],
        )

    def test_expired_waiver_blocks(self):
        errors = check(
            "QA-GOV-007", "waiver_not_expired",
            waiver_artifacts(waiver(expires_at="2020-01-01T00:00:00Z")),
            now="2026-12-04T00:00:00Z",
        )
        self.assertTrue(any("WVR-1" in e for e in errors))

    def test_waiver_digest_presence(self):
        errors = check(
            "QA-GOV-008", "waiver_digest_matches",
            waiver_artifacts(waiver(ledger_digest="")),
        )
        self.assertTrue(any("WVR-1" in e for e in errors))

    def test_waiver_separation_of_duties(self):
        errors = check(
            "QA-GOV-009", "waiver_separation_of_duties",
            waiver_artifacts(waiver(
                residual_risk_owner="qa-lead@example.com",
                approved_by=["qa-lead@example.com"],
            )),
        )
        self.assertTrue(any("WVR-1" in e for e in errors))

    def test_waiver_signature_required(self):
        errors = check(
            "QA-GOV-002", "waiver_signature_valid",
            waiver_artifacts(waiver(signature="")),
        )
        self.assertTrue(any("WVR-1" in e for e in errors))

    def test_waiver_signature_must_be_hmac_sha256(self):
        errors = check(
            "QA-GOV-002", "waiver_signature_valid",
            waiver_artifacts(waiver(signature="signed-by-human")),
        )
        self.assertTrue(any("WVR-1" in e for e in errors))
        self.assertEqual(
            check("QA-GOV-002", "waiver_signature_valid",
                  waiver_artifacts(waiver(signature="hmac-sha256:deadbeef"))),
            [],
        )

    # -- QA-GOV-003 ----------------------------------------------------------
    def test_schema_profile_must_match(self):
        data = {
            "coverage_profile": "obligation-v1",
            "test_case_ir": {"schema_version": "1.0", "test_cases": []},
        }
        errors = check("QA-GOV-003", "schema_version_profile", data)
        self.assertTrue(errors)
        data = {
            "coverage_profile": "legacy",
            "test_case_ir": {"schema_version": "2.0", "test_cases": []},
        }
        self.assertTrue(
            check("QA-GOV-003", "schema_version_profile", data)
        )

    def test_schema_profile_allows_migration_pending_with_ledger(self):
        data = {
            "coverage_profile": "obligation-v1",
            "test_case_ir": {"schema_version": "1.0", "test_cases": []},
            "coverage_obligation_ir": {"obligations": []},
        }
        self.assertEqual(
            check("QA-GOV-003", "schema_version_profile", data), []
        )

    def test_schema_profile_blocks_v2_without_ledger(self):
        data = {
            "coverage_profile": "obligation-v1",
            "test_case_ir": {"schema_version": "2.0", "test_cases": []},
        }
        errors = check("QA-GOV-003", "schema_version_profile", data)
        self.assertTrue(
            any("coverage_obligation_ir" in error for error in errors),
            errors,
        )

    def test_schema_profile_blocks_unknown_profile(self):
        data = {
            "coverage_profile": "obligation-v2",
            "test_case_ir": {"schema_version": "1.0", "test_cases": []},
        }
        errors = check("QA-GOV-003", "schema_version_profile", data)
        self.assertTrue(
            any("未知 coverage_profile" in error for error in errors),
            errors,
        )

    def test_obligation_profile_runs_v2_quality_rules_on_schema_1(self):
        data = {
            "coverage_profile": "obligation-v1",
            "test_case_ir": {
                "schema_version": "1.0",
                "test_cases": [{"case_id": "TC-1", "steps": ["提交订单"]}],
            },
        }
        errors = check("QA-CASE-101", "iso29119_fields_present", data)
        self.assertTrue(errors)
        self.assertTrue(any("ISO 29119-3" in error for error in errors))

    # -- 分发表与规则文件 ----------------------------------------------------
    def test_validator_dispatch_table_covers_all_quality_names(self):
        expected = {
            "iso29119_fields_present",
            "objective_traceable",
            "precision_no_vague_terms",
            "expected_results_verifiable",
            "test_data_specific",
            "preconditions_sufficient",
            "environment_present",
            "postconditions_present",
            "pass_fail_criteria_present",
            "case_intent_unique",
            "case_conciseness",
            "nine_criteria_self_check",
            "obligation_traceability",
            "risk_traceability",
            "coverage_evidence_source_refs",
            "mandatory_rule_not_disabled",
            "waiver_signature_valid",
            "schema_version_profile",
            "waiver_requires_residual_owner",
            "waiver_requires_compensating_verification",
            "critical_waiver_two_approvers",
            "waiver_not_expired",
            "waiver_digest_matches",
            "waiver_separation_of_duties",
        }
        self.assertTrue(expected.issubset(set(VALIDATORS)))

    def test_all_quality_rule_files_are_valid_and_registered(self):
        rules = load_rules(ROOT / "rules" / "global")
        by_id = {item.get("id"): item for item in rules}
        expected_ids = (
            [f"QA-CASE-{number}" for number in range(101, 113)]
            + [f"QA-TRACE-{number}" for number in range(101, 104)]
            + [f"QA-GOV-{number:03d}" for number in range(1, 10)]
        )
        for rule_id in expected_ids:
            self.assertIn(rule_id, by_id, msg=rule_id)
            item = by_id[rule_id]
            self.assertEqual(item.get("scope"), "global")
            expected_type = "default" if rule_id == "QA-CASE-111" else "mandatory"
            self.assertEqual(item.get("type"), expected_type, msg=rule_id)
            self.assertTrue(item.get("condition") or rule_id.startswith("QA-GOV-00"))
            self.assertTrue(item.get("instruction"), msg=rule_id)
            self.assertTrue(item.get("validation"), msg=rule_id)
            self.assertTrue(item.get("severity"), msg=rule_id)
            self.assertIs(item.get("enabled"), True, msg=rule_id)
            for name in item["validation"]:
                self.assertIn(name, VALIDATORS, msg=f"{rule_id}: {name}")
        self.assertEqual(validate_rules(rules), [])


class GoldenV2MandatoryRuleTest(unittest.TestCase):
    """ORD-001-V2 参考运行必须通过选定的强制质量规则。"""

    def test_reference_passes_selected_mandatory_rules(self):
        import json

        from tools.atd.artifacts import load_run_artifacts

        run_dir = (
            ROOT / "evaluation/golden-dataset/reference/ORD-001-V2"
        )
        artifacts = load_run_artifacts(run_dir)
        artifacts["run"] = json.loads(
            (run_dir / "run.json").read_text(encoding="utf-8")
        )
        expected = {
            "QA-TRACE-103": "coverage_evidence_source_refs",
            "QA-CASE-106": "preconditions_sufficient",
            "QA-COV-116": "coverage_targets_declared",
            "QA-CASE-105": "test_data_specific",
        }
        for rule_id, validation in expected.items():
            errors = check_rule_compliance(
                {"id": rule_id, "validation": [validation]}, artifacts
            )
            self.assertEqual(errors, [], msg=rule_id)

    def test_null_test_data_is_specific(self):
        case = v2_case(test_data=[{"amount": None}])
        errors = check_rule_compliance(
            rule("QA-CASE-105", ["test_data_specific"]),
            case_artifacts(case),
        )
        self.assertEqual(errors, [])


if __name__ == "__main__":
    unittest.main()
