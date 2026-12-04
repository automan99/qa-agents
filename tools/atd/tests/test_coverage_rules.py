"""覆盖义务规则（QA-COV-101..116）与校验器分发表测试。"""
import unittest
from pathlib import Path

from tools.atd.coverage import (
    build_ledger,
    derive_obligations,
    load_catalog,
)
from tools.atd.rules import (
    VALIDATORS,
    check_rule_compliance,
    load_rules,
    select_rules,
    validate_rules,
)

ROOT = Path(__file__).resolve().parents[3]
CATALOG = load_catalog(ROOT / "coverage" / "catalog.yaml")


def rule(rule_id, validations, **overrides):
    data = {"id": rule_id, "validation": validations, "type": "mandatory"}
    data.update(overrides)
    return data


def obligation(obligation_id="COB-1", status="covered", family="boundary",
               risk="HIGH", **overrides):
    data = {
        "obligation_id": obligation_id,
        "status": status,
        "family": family,
        "risk_level": risk,
        "target": {"type": "requirement", "id": "REQ-1"},
        "coverage_item": "min",
        "required_evidence": [],
        "covered_by": {"test_point_ids": [], "test_case_ids": []},
    }
    data.update(overrides)
    return data


def artifacts(*obligations, **extra):
    data = {
        "coverage_obligation_ir": {"obligations": list(obligations)},
    }
    data.update(extra)
    return data


def check(rule_id, validation, artifacts_dict):
    return check_rule_compliance(rule(rule_id, [validation]), artifacts_dict)


def parameter_artifacts(strength=2):
    return {
        "test_model_ir": {"schema_version": "2.0", "models": [{
            "id": "TM-PARAMS", "type": "parameter_model",
            "parameters": [
                {"name": "channel", "levels": ["web", "app", "api"]},
                {"name": "currency", "levels": ["CNY", "USD"]},
                {"name": "vip", "levels": [True, False]},
            ],
            "strength": strength,
        }]},
        "requirement_ir": {"schema_version": "2.0", "requirements": [{
            "id": "REQ-PARAM", "title": "checkout", "description": "d",
            "type": "functional", "priority": "P1",
            "acceptance_criteria": ["ok"],
            "source_refs": [{"document": "PRD-1"}],
            "trust_level": "explicit_requirement", "confidence": 1.0,
            "status": "active",
        }]},
    }


def is_tuple_obligation(obligation):
    return (
        str(obligation.get("dimension_id") or "") == "PARAM"
        or str(obligation.get("coverage_item") or "").startswith("tuple:")
    )


def tuple_ledger(artifacts, *, covered=False):
    obligations = derive_obligations(artifacts, CATALOG)
    if covered:
        for obligation in obligations:
            if is_tuple_obligation(obligation):
                obligation["status"] = "covered"
    return build_ledger(obligations, artifacts, catalog_version="1.0.0")


class CoverageRulesTest(unittest.TestCase):
    # -- 分发表基础 ---------------------------------------------------------
    def test_uncovered_obligation_blocks(self):
        errors = check_rule_compliance(
            rule("QA-COV-101", ["obligation_all_dispositioned"]),
            {"coverage_obligation_ir": {"obligations": [{
                "obligation_id": "COB-1", "status": "uncovered",
            }]}},
        )
        self.assertTrue(any("COB-1" in e for e in errors))

    def test_covered_obligation_needs_matching_evidence(self):
        errors = check_rule_compliance(
            rule("QA-COV-102", ["covered_obligation_has_evidence"]),
            {
                "coverage_obligation_ir": {"obligations": [{
                    "obligation_id": "COB-1", "status": "covered",
                    "required_evidence": [{"field": "x", "match": "equals"}],
                }]},
                "test_case_ir": {"test_cases": [{
                    "case_id": "TC-1",
                    "coverage_obligation_ids": ["COB-1"],
                    "coverage_evidence": [{"obligation_id": "COB-1"}],
                }]},
            },
        )
        self.assertTrue(any("COB-1" in e for e in errors))

    def test_unknown_validator_fails_closed(self):
        errors = check_rule_compliance(
            rule("QA-X", ["no_such_validator"]), {}
        )
        self.assertTrue(any("未知" in e for e in errors))

    def test_validator_dispatch_table_covers_all_cov_names(self):
        expected = {
            "obligation_all_dispositioned",
            "covered_obligation_has_evidence",
            "risk_obligation_status_complete",
            "boundary_coverage_complete",
            "decision_rule_coverage_complete",
            "state_transition_coverage_complete",
            "permission_matrix_coverage_complete",
            "data_lifecycle_coverage_complete",
            "interface_operation_coverage_complete",
            "exception_coverage_complete",
            "combinatorial_strength_met",
            "no_duplicate_obligation_disposition",
            "pending_blocks_high_risk",
            "waiver_approved_for_na",
            "reviewer_obligations_addressed",
            "coverage_targets_declared",
        }
        self.assertTrue(expected.issubset(set(VALIDATORS)))

    # -- legacy 保护 --------------------------------------------------------
    def test_legacy_v1_artifact_is_skipped(self):
        data = artifacts(obligation(status="uncovered"))
        data["test_case_ir"] = {"schema_version": "1.0", "test_cases": []}
        for validation in (
            "obligation_all_dispositioned",
            "covered_obligation_has_evidence",
            "pending_blocks_high_risk",
            "coverage_targets_declared",
        ):
            self.assertEqual(
                check("QA-COV-X", validation, data), [],
                msg=validation,
            )

    def test_missing_ledger_is_skipped(self):
        self.assertEqual(
            check("QA-COV-X", "obligation_all_dispositioned", {}), []
        )
        self.assertEqual(
            check(
                "QA-COV-X",
                "obligation_all_dispositioned",
                {"test_case_ir": {"schema_version": "2.0", "test_cases": []}},
            ),
            [],
        )

    def test_v2_marker_without_explicit_version_is_evaluated(self):
        data = artifacts(obligation(status="uncovered"))
        data["test_case_ir"] = {"test_cases": [{
            "case_id": "TC-1",
            "coverage_obligation_ids": ["COB-1"],
            "coverage_evidence": [],
        }]}
        self.assertTrue(
            check("QA-COV-101", "obligation_all_dispositioned", data)
        )

    # -- 101 / 102 ----------------------------------------------------------
    def test_dispositioned_statuses_pass(self):
        rows = [
            obligation("COB-1", "covered"),
            obligation("COB-2", "not_applicable", family="data"),
            obligation("COB-3", "waived", family="exception"),
            obligation("COB-4", "pending", family="time", risk="MEDIUM"),
        ]
        self.assertEqual(
            check("QA-COV-101", "obligation_all_dispositioned", artifacts(*rows)),
            [],
        )

    def test_matching_evidence_passes(self):
        data = artifacts(obligation(
            "COB-1", "covered",
            required_evidence=[{"field": "x", "match": "equals"}],
            expected_values={"x": 1},
        ))
        data["test_case_ir"] = {"schema_version": "2.0", "test_cases": [{
            "case_id": "TC-1",
            "coverage_obligation_ids": ["COB-1"],
            "coverage_evidence": [{"obligation_id": "COB-1", "x": 1}],
        }]}
        self.assertEqual(
            check("QA-COV-102", "covered_obligation_has_evidence", data), []
        )

    # -- 103 ----------------------------------------------------------------
    def test_high_risk_pending_is_not_closed(self):
        errors = check(
            "QA-COV-103", "risk_obligation_status_complete",
            artifacts(obligation("COB-1", "pending", risk="CRITICAL")),
        )
        self.assertTrue(any("COB-1" in e for e in errors))

    # -- 104..110 家族完整性 ------------------------------------------------
    def test_boundary_obligation_needs_terminal_and_expected_values(self):
        errors = check(
            "QA-COV-104", "boundary_coverage_complete",
            artifacts(obligation(
                "COB-1", "point_covered",
                required_evidence=[{"field": "boundary_value", "match": "equals"}],
            )),
        )
        self.assertTrue(any("COB-1" in e for e in errors))
        self.assertTrue(any("boundary_value" in e for e in errors))
        good = obligation(
            "COB-1", "covered",
            required_evidence=[{"field": "boundary_value", "match": "equals"}],
            expected_values={"boundary_value": 0},
        )
        self.assertEqual(
            check("QA-COV-104", "boundary_coverage_complete", artifacts(good)), []
        )

    def test_decision_obligation_must_be_dispositioned(self):
        errors = check(
            "QA-COV-105", "decision_rule_coverage_complete",
            artifacts(obligation(
                "COB-1", "uncovered", family="decision",
                coverage_item="rule",
            )),
        )
        self.assertTrue(any("COB-1" in e for e in errors))

    def test_state_valid_transition_requires_invalid_transition(self):
        valid = obligation(
            "COB-V", "covered", family="state",
            coverage_item="transition_valid",
            target={"type": "state", "id": "TM-1"},
        )
        errors = check(
            "QA-COV-106", "state_transition_coverage_complete", artifacts(valid)
        )
        self.assertTrue(any("transition_invalid" in e for e in errors))
        invalid = obligation(
            "COB-I", "covered", family="state",
            coverage_item="transition_invalid",
            target={"type": "state", "id": "TM-1"},
        )
        self.assertEqual(
            check(
                "QA-COV-106", "state_transition_coverage_complete",
                artifacts(valid, invalid),
            ),
            [],
        )

    def test_permission_allow_requires_deny(self):
        allow = obligation(
            "COB-A", "covered", family="permission",
            coverage_item="allow",
            target={"type": "permission", "id": "TM-ROLE"},
        )
        errors = check(
            "QA-COV-107", "permission_matrix_coverage_complete", artifacts(allow)
        )
        self.assertTrue(any("deny" in e for e in errors))
        deny = obligation(
            "COB-D", "covered", family="permission",
            coverage_item="deny",
            target={"type": "permission", "id": "TM-ROLE"},
        )
        self.assertEqual(
            check(
                "QA-COV-107", "permission_matrix_coverage_complete",
                artifacts(allow, deny),
            ),
            [],
        )

    def test_data_lifecycle_requires_all_crud_items(self):
        create = obligation(
            "COB-C", "covered", family="data",
            coverage_item="create",
            target={"type": "data_entity", "id": "order"},
        )
        errors = check(
            "QA-COV-108", "data_lifecycle_coverage_complete", artifacts(create)
        )
        self.assertTrue(any("生命周期" in e for e in errors))
        rows = [create] + [
            obligation(
                f"COB-{item}", "covered", family="data",
                coverage_item=item,
                target={"type": "data_entity", "id": "order"},
            )
            for item in ("read", "update", "delete")
        ]
        self.assertEqual(
            check(
                "QA-COV-108", "data_lifecycle_coverage_complete",
                artifacts(*rows),
            ),
            [],
        )

    def test_interface_operation_is_required(self):
        param = obligation(
            "COB-P", "covered", family="interface",
            coverage_item="parameter_required",
            target={"type": "interface", "operation_id": "IF-1"},
        )
        errors = check(
            "QA-COV-109", "interface_operation_coverage_complete", artifacts(param)
        )
        self.assertTrue(any("operation" in e for e in errors))
        op = obligation(
            "COB-O", "covered", family="interface",
            coverage_item="operation",
            target={"type": "interface", "operation_id": "IF-1"},
        )
        self.assertEqual(
            check(
                "QA-COV-109", "interface_operation_coverage_complete",
                artifacts(param, op),
            ),
            [],
        )

    def test_exception_pending_high_risk_blocks(self):
        errors = check(
            "QA-COV-110", "exception_coverage_complete",
            artifacts(obligation(
                "COB-E", "pending", family="exception", risk="HIGH",
            )),
        )
        self.assertTrue(any("COB-E" in e for e in errors))
        self.assertEqual(
            check(
                "QA-COV-110", "exception_coverage_complete",
                artifacts(obligation("COB-E", "covered", family="exception")),
            ),
            [],
        )

    # -- 111 ----------------------------------------------------------------
    def test_tuple_coverage_computed_from_real_ledger(self):
        artifacts = parameter_artifacts()
        low = {
            "coverage_obligation_ir": tuple_ledger(artifacts),
            "test_model_ir": artifacts["test_model_ir"],
        }
        errors = check("QA-COV-111", "combinatorial_strength_met", low)
        self.assertTrue(
            any("tuple_coverage" in error for error in errors), errors
        )
        good = {
            "coverage_obligation_ir": tuple_ledger(artifacts, covered=True),
            "test_model_ir": artifacts["test_model_ir"],
        }
        self.assertEqual(
            check("QA-COV-111", "combinatorial_strength_met", good), []
        )

    def test_declared_strength_below_pairwise_fails(self):
        artifacts = parameter_artifacts(strength=1)
        data = {
            "coverage_obligation_ir": tuple_ledger(artifacts, covered=True),
            "test_model_ir": artifacts["test_model_ir"],
        }
        errors = check("QA-COV-111", "combinatorial_strength_met", data)
        self.assertTrue(
            any("组合强度" in error or "pairwise" in error for error in errors),
            errors,
        )

    def test_param_model_missing_is_not_silently_ignored(self):
        artifacts = {"interface_ir": {
            "schema_version": "2.0",
            "interfaces": [{
                "id": "IF-P",
                "parameters": [
                    {"name": "channel", "enum": ["web", "app"]},
                    {"name": "currency", "enum": ["CNY", "USD"]},
                    {"name": "vip", "enum": ["a", "b"]},
                ],
            }],
        }}
        obligations = derive_obligations(artifacts, CATALOG)
        ledger = build_ledger(
            obligations, artifacts, catalog_version="1.0.0"
        )
        errors = check(
            "QA-COV-111", "combinatorial_strength_met",
            {"coverage_obligation_ir": ledger},
        )
        self.assertTrue(
            any("parameter_model" in error for error in errors), errors
        )

    # -- 112 ----------------------------------------------------------------
    def test_duplicate_obligation_and_disposition_detected(self):
        errors = check(
            "QA-COV-112", "no_duplicate_obligation_disposition",
            artifacts(obligation("COB-1"), obligation("COB-1")),
        )
        self.assertTrue(any("重复" in e for e in errors))
        data = artifacts(obligation("COB-1"))
        data["coverage_disposition_ir"] = {"dispositions": [
            {"obligation_id": "COB-1", "requested_disposition": "pending",
             "rationale": "q", "question": "q"},
            {"obligation_id": "COB-1", "requested_disposition": "pending",
             "rationale": "q", "question": "q"},
        ]}
        self.assertTrue(
            any("重复" in e for e in check(
                "QA-COV-112", "no_duplicate_obligation_disposition", data
            ))
        )

    # -- 113 ----------------------------------------------------------------
    def test_pending_blocks_high_risk_only(self):
        errors = check(
            "QA-COV-113", "pending_blocks_high_risk",
            artifacts(obligation("COB-H", "pending", risk="HIGH")),
        )
        self.assertTrue(any("COB-H" in e for e in errors))
        self.assertEqual(
            check(
                "QA-COV-113", "pending_blocks_high_risk",
                artifacts(obligation("COB-M", "pending", risk="MEDIUM")),
            ),
            [],
        )

    # -- 114 ----------------------------------------------------------------
    def test_na_requires_approved_waiver(self):
        na = obligation(
            "COB-1", "not_applicable", risk="HIGH",
        )
        errors = check(
            "QA-COV-114", "waiver_approved_for_na", artifacts(na)
        )
        self.assertTrue(any("COB-1" in e for e in errors))
        data = artifacts(na)
        data["coverage_waiver"] = {"waivers": [{
            "waiver_id": "WVR-1", "obligation_id": "COB-1",
            "risk_level": "HIGH",
            "approved_by": ["qa-lead"], "expires_at": "2099-01-01T00:00:00Z",
            "residual_risk_owner": "owner@example.com",
        }]}
        self.assertEqual(
            check("QA-COV-114", "waiver_approved_for_na", data), []
        )
        proposed = obligation(
            "COB-2", "not_applicable_proposed", risk="LOW",
        )
        self.assertTrue(
            check(
                "QA-COV-114", "waiver_approved_for_na", artifacts(proposed)
            )
        )

    def test_low_na_requires_reviewer_disposition(self):
        na = obligation("COB-1", "not_applicable", risk="LOW")
        self.assertTrue(
            check("QA-COV-114", "waiver_approved_for_na", artifacts(na))
        )
        data = artifacts(na)
        data["coverage_disposition_ir"] = {"dispositions": [{
            "obligation_id": "COB-1",
            "requested_disposition": "not_applicable",
            "rationale": "reviewer confirmed",
        }]}
        self.assertEqual(
            check("QA-COV-114", "waiver_approved_for_na", data), []
        )

    # -- 115 ----------------------------------------------------------------
    def test_reviewer_obligations_must_be_addressed(self):
        review = {
            "coverage_obligation_ir": {"obligations": []},
            "review_obligations": {"obligations": [{
                "obligation_id": "COB-R", "family": "reviewer",
                "coverage_item": "adversarial",
                "target": {"type": "module", "id": "M1"},
                "required_evidence": [{"field": "scenario"}],
                "source_refs": [{"document": "review"}],
                "rationale": "independent omission",
            }]},
        }
        errors = check(
            "QA-COV-115", "reviewer_obligations_addressed", review
        )
        self.assertTrue(any("COB-R" in e for e in errors))
        data = {**review, **artifacts(obligation(
            "COB-R", "covered", family="reviewer",
        ))}
        self.assertEqual(
            check("QA-COV-115", "reviewer_obligations_addressed", data), []
        )

    # -- 116 ----------------------------------------------------------------
    def test_coverage_targets_must_declare_family_and_tier(self):
        data = artifacts(obligation("COB-1", family="boundary", risk="HIGH"))
        data["strategy_ir"] = {"coverage_targets": {}}
        errors = check(
            "QA-COV-116", "coverage_targets_declared", data
        )
        self.assertTrue(any("boundary" in e for e in errors))
        data["strategy_ir"] = {
            "coverage_targets": {"boundary": {"HIGH": "100%"}}
        }
        self.assertEqual(
            check("QA-COV-116", "coverage_targets_declared", data), []
        )

    # -- 规则文件与可选字段 -------------------------------------------------
    def test_all_rule_files_are_valid(self):
        rules = load_rules(ROOT / "rules" / "global")
        by_id = {item.get("id"): item for item in rules}
        for number in range(101, 117):
            rule_id = f"QA-COV-{number}"
            self.assertIn(rule_id, by_id)
            item = by_id[rule_id]
            self.assertEqual(item.get("scope"), "global")
            self.assertEqual(item.get("type"), "mandatory")
            self.assertTrue(item.get("condition"))
            self.assertTrue(item.get("instruction"))
            self.assertTrue(item.get("validation"))
            self.assertEqual(item.get("schema_versions"), ["2.0"])
            self.assertTrue(item.get("risk_tiers"))
            self.assertTrue(item.get("severity"))
            self.assertIs(item.get("enabled"), True)
            for name in item["validation"]:
                self.assertIn(name, VALIDATORS, msg=f"{rule_id}: {name}")
        self.assertEqual(validate_rules(rules), [])

    def test_select_rules_honours_schema_and_risk_facts(self):
        item = rule(
            "QA-COV-101", ["obligation_all_dispositioned"],
            scope="global", schema_versions=["2.0"],
            risk_tiers=["CRITICAL", "HIGH"], enabled=True,
        )
        self.assertEqual(
            select_rules([item], ["global"], {"schema_version_1"}), []
        )
        self.assertEqual(
            select_rules([item], ["global"], {"schema_version_2"}),
            [item],
        )
        self.assertEqual(
            select_rules([item], ["global"], {"risk_tier_LOW"}), []
        )
        self.assertEqual(
            select_rules([item], ["global"], {"risk_tier_HIGH"}), [item]
        )


if __name__ == "__main__":
    unittest.main()
