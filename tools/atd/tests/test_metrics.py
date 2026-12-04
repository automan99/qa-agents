import unittest

from tools.atd.metrics import compute_change_metrics, compute_design_metrics
from tools.atd.traceability import build_traceability


def design_artifacts() -> dict:
    return {
        "requirement_ir": {
            "requirements": [
                {
                    "id": "REQ-1",
                    "trust_level": "explicit_requirement",
                    "status": "active",
                    "acceptance_criteria": ["accepted"],
                },
                {
                    "id": "REQ-2",
                    "trust_level": "pending_assumption",
                    "status": "active",
                    "acceptance_criteria": [],
                },
            ]
        },
        "business_rule_ir": {
            "rules": [{"id": "BR-1"}, {"id": "BR-2"}]
        },
        "test_point_ir": {
            "test_points": [
                {
                    "id": "TP-1",
                    "requirement_ids": ["REQ-1"],
                    "rule_ids": ["BR-1"],
                }
            ]
        },
        "test_case_ir": {
            "test_cases": [
                {"case_id": "TC-1", "test_point_ids": ["TP-1"]},
                {"case_id": "TC-1", "test_point_ids": ["TP-1"]},
            ]
        },
    }


class DesignMetricsTest(unittest.TestCase):
    def test_coverage_duplicates_and_assumptions(self):
        artifacts = design_artifacts()
        traceability = build_traceability(artifacts)
        metrics = compute_design_metrics(artifacts, traceability)
        self.assertEqual(metrics["requirement_coverage"], 0.5)
        self.assertEqual(metrics["test_point_coverage"], 1.0)
        self.assertEqual(metrics["business_rule_coverage"], 0.5)
        self.assertEqual(metrics["acceptance_criteria_coverage"], 0.5)
        self.assertEqual(metrics["duplicate_rate"], 0.5)
        self.assertEqual(metrics["unsupported_assumption_rate"], 0.5)
        self.assertEqual(metrics["traceability_completeness"], 1.0)

    def test_empty_artifacts(self):
        metrics = compute_design_metrics(
            {},
            {
                "nodes": [],
                "coverage": {
                    "requirements": {"total": 0, "covered": 0},
                    "test_points": {"total": 0, "covered": 0},
                    "test_cases": {"total": 0},
                },
                "orphans": {
                    "business_rules": [],
                    "test_points": [],
                    "test_cases": [],
                },
            },
        )
        self.assertEqual(metrics["requirement_coverage"], 0.0)
        self.assertEqual(metrics["duplicate_rate"], 0.0)

    def test_obligation_metrics_default_without_ledger(self):
        artifacts = design_artifacts()
        metrics = compute_design_metrics(
            artifacts, build_traceability(artifacts)
        )
        self.assertEqual(metrics["obligation_total"], 0)
        self.assertEqual(
            metrics["obligation_disposition_completeness"], 1.0
        )
        self.assertEqual(metrics["obligation_evidence_coverage"], 1.0)
        self.assertEqual(metrics["risk_coverage_weighted"], 1.0)
        self.assertEqual(metrics["risk_closure_weighted"], 1.0)
        self.assertEqual(
            metrics["case_quality_machine_checks_pass_rate"], 1.0
        )


class ChangeMetricsTest(unittest.TestCase):
    def test_action_and_impact_counts(self):
        change_set = {
            "changes": [
                {"asset_id": "A", "action": "MODIFIED"},
                {"asset_id": "B", "action": "UNCHANGED"},
                {"asset_id": "C", "action": "ADDED"},
                {"asset_id": "D", "action": "OBSOLETE"},
            ]
        }
        impact = {
            "affected_assets": [
                {"asset_id": "A", "impact_level": "HIGH"},
                {"asset_id": "C", "impact_level": "MEDIUM"},
            ]
        }
        metrics = compute_change_metrics(change_set, impact)
        self.assertEqual(metrics["action_counts"]["MODIFIED"], 1)
        self.assertEqual(metrics["action_counts"]["UNCHANGED"], 1)
        self.assertEqual(metrics["impact_level_counts"]["HIGH"], 1)
        self.assertEqual(metrics["affected_assets"], 2)


class NearDuplicateMetricTest(unittest.TestCase):
    def test_near_duplicate_pairs_are_reported_as_warnings(self):
        from tools.atd.metrics import near_duplicate_warnings

        cases = [
            {
                "case_id": "TC-1",
                "steps": ["提交金额为 0 的订单"],
                "expected_results": ["返回 HTTP 400"],
            },
            {
                "case_id": "TC-2",
                "steps": ["提交金额为 0 的订单"],
                "expected_results": ["返回 HTTP 400"],
            },
            {
                "case_id": "TC-3",
                "steps": ["提交有效金额 200 的订单"],
                "expected_results": ["创建成功"],
            },
        ]
        self.assertEqual(near_duplicate_warnings(cases), 1)


if __name__ == "__main__":
    unittest.main()
