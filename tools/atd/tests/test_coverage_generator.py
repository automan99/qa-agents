import unittest
from pathlib import Path

from tools.atd.coverage import derive_obligations, load_catalog

ROOT = Path(__file__).resolve().parents[3]
CATALOG = load_catalog(ROOT / "coverage" / "catalog.yaml")
SOURCE = [{"document": "PRD-1", "version": "v1", "section": "1"}]


def boundary_artifacts(version="v1"):
    return {
        "requirement_ir": {
            "requirements": [{
                "id": "REQ-1", "title": "amount", "description": "d",
                "type": "functional", "priority": "P0",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
                "boundaries": [{
                    "id": "BND-1", "field": "amount", "value_type": "decimal",
                    "min": 200, "max": 1000,
                    "inclusive_min": True, "inclusive_max": True,
                }],
            }]
        }
    }


def requirement_with_boundary(boundary):
    return {
        "requirement_ir": {
            "requirements": [{
                "id": "REQ-BND", "title": "name length", "description": "d",
                "type": "functional", "priority": "P0",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
                "boundaries": [boundary],
            }]
        }
    }


def rule_artifacts(rule_ids=("BR-1", "BR-2"), condition_rule_ids=("BR-1",)):
    rules = []
    for rule_id in rule_ids:
        rule = {
            "id": rule_id,
            "content": f"rule {rule_id}",
            "source_refs": SOURCE,
            "confidence": 1.0,
            "status": "active",
        }
        if rule_id in condition_rule_ids:
            rule["conditions"] = ["amount > 0"]
        rules.append(rule)
    return {"business_rule_ir": {"rules": rules}}


class CoverageGeneratorTest(unittest.TestCase):
    def test_boundary_items_are_complete(self):
        obligations = derive_obligations(boundary_artifacts(), CATALOG)
        items = {
            o["coverage_item"] for o in obligations
            if o["family"] == "boundary"
            and o["dimension_id"] == "BVA"
            and o["target"]["id"] == "REQ-1"
        }
        self.assertEqual(items, {
            "min", "min_inside", "min_outside",
            "max", "max_inside", "max_outside",
        })

    def test_missing_boundary_value_produces_pending_info(self):
        artifacts = boundary_artifacts()
        artifacts["requirement_ir"]["requirements"][0]["boundaries"][0].pop("min")
        obligations = derive_obligations(artifacts, CATALOG)
        pending = [o for o in obligations if o["status"] == "pending"]
        self.assertTrue(any(o["family"] == "boundary" for o in pending))
        self.assertTrue(all(o.get("question") for o in pending))

    def test_ids_are_stable_across_source_version_changes(self):
        v1 = derive_obligations(boundary_artifacts("v1"), CATALOG)
        v2 = derive_obligations(boundary_artifacts("v2"), CATALOG)
        self.assertEqual(
            [o["obligation_id"] for o in v1],
            [o["obligation_id"] for o in v2],
        )

    def test_deprecated_requirement_is_excluded(self):
        artifacts = boundary_artifacts()
        artifacts["requirement_ir"]["requirements"][0]["status"] = "deprecated"
        obligations = derive_obligations(artifacts, CATALOG)
        self.assertFalse(any(o["target"]["id"] == "REQ-1" for o in obligations))

    def test_pending_confirmation_generates_pending_info(self):
        artifacts = boundary_artifacts()
        artifacts["requirement_ir"]["requirements"][0]["status"] = "pending_confirmation"
        obligations = derive_obligations(artifacts, CATALOG)
        self.assertTrue(any(o["status"] == "pending" for o in obligations))

    def test_functional_rule_generates_from_conditions(self):
        obligations = derive_obligations(
            rule_artifacts(rule_ids=("BR-1",)), CATALOG
        )
        rules = [
            o for o in obligations
            if o["family"] == "functional" and o["dimension_id"] == "RULE"
        ]
        self.assertEqual(len(rules), 1)
        self.assertEqual(rules[0]["coverage_item"], "business_rule")
        self.assertEqual(
            rules[0]["target"],
            {"type": "business_rule", "id": "BR-1", "rule": "BR-1"},
        )
        self.assertEqual(rules[0]["status"], "uncovered")
        matches = {
            item["field"]: item["match"]
            for item in rules[0]["required_evidence"]
        }
        self.assertEqual(matches, {
            "condition_values": "non_empty",
            "expected_action": "non_empty",
        })

    def test_functional_rule_missing_conditions_is_pending(self):
        obligations = derive_obligations(
            rule_artifacts(condition_rule_ids=("BR-1",)), CATALOG
        )
        by_rule = {
            o["target"]["id"]: o for o in obligations
            if o["family"] == "functional" and o["dimension_id"] == "RULE"
        }
        self.assertEqual(set(by_rule), {"BR-1", "BR-2"})
        self.assertEqual(by_rule["BR-2"]["status"], "pending")
        self.assertTrue(by_rule["BR-2"].get("question"))

    def test_length_boundary_items_are_derived(self):
        artifacts = requirement_with_boundary({
            "id": "BND-LEN", "field": "name", "value_type": "string",
            "min_length": 1, "max_length": 10,
        })
        obligations = [
            o for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "boundary" and o["dimension_id"] == "LENGTH"
        ]
        by_item = {o["coverage_item"]: o for o in obligations}
        self.assertEqual(
            set(by_item), {"min_length", "max_length", "max_length_plus_one"}
        )
        self.assertEqual(
            by_item["min_length"]["expected_values"],
            {"boundary_field": "name", "boundary_value": 1},
        )
        self.assertEqual(
            by_item["max_length"]["expected_values"],
            {"boundary_field": "name", "boundary_value": 10},
        )
        self.assertEqual(
            by_item["max_length_plus_one"]["expected_values"],
            {"boundary_field": "name", "boundary_value": 11},
        )

    def test_length_boundary_missing_max_is_pending(self):
        artifacts = requirement_with_boundary({
            "id": "BND-LEN", "field": "name", "value_type": "string",
            "min_length": 1,
        })
        by_item = {
            o["coverage_item"]: o
            for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "boundary" and o["dimension_id"] == "LENGTH"
        }
        self.assertEqual(by_item["min_length"]["status"], "uncovered")
        for item in ("max_length", "max_length_plus_one"):
            self.assertEqual(by_item[item]["status"], "pending")
            self.assertTrue(by_item[item].get("question"))

    def test_decimal_precision_is_derived(self):
        artifacts = requirement_with_boundary({
            "id": "BND-DEC", "field": "price", "value_type": "decimal",
            "precision": 2,
        })
        decimal = [
            o for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "boundary" and o["dimension_id"] == "DECIMAL"
        ]
        self.assertEqual(len(decimal), 1)
        self.assertEqual(decimal[0]["coverage_item"], "precision")
        self.assertEqual(
            decimal[0]["expected_values"],
            {"boundary_field": "price", "boundary_value": 2},
        )

    def test_decimal_missing_precision_is_pending(self):
        artifacts = requirement_with_boundary({
            "id": "BND-DEC", "field": "price", "value_type": "decimal",
        })
        decimal = [
            o for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "boundary" and o["dimension_id"] == "DECIMAL"
        ]
        self.assertEqual(len(decimal), 1)
        self.assertEqual(decimal[0]["status"], "pending")
        self.assertTrue(decimal[0].get("question"))
