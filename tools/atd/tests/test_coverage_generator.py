import unittest
from pathlib import Path

from tools.atd.coverage import derive_obligations, load_catalog, typed_target_key

ROOT = Path(__file__).resolve().parents[3]
CATALOG = load_catalog(ROOT / "coverage" / "catalog.yaml")
SOURCE = [{"document": "PRD-1", "version": "v1", "section": "1"}]


def boundary_artifacts(version="v1"):
    source = [{"document": "PRD-1", "version": version, "section": "1"}]
    return {
        "requirement_ir": {
            "requirements": [{
                "id": "REQ-1", "title": "amount", "description": "d",
                "type": "functional", "priority": "P0",
                "acceptance_criteria": ["ok"], "source_refs": source,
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


def requirement_with_boundaries(boundaries):
    return {
        "requirement_ir": {
            "requirements": [{
                "id": "REQ-BND", "title": "name length", "description": "d",
                "type": "functional", "priority": "P0",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
                "boundaries": boundaries,
            }]
        }
    }


def requirement_with_boundary(boundary):
    return requirement_with_boundaries([boundary])


def exception_artifacts(exceptions, status="active"):
    return {
        "requirement_ir": {
            "requirements": [{
                "id": "REQ-EXC", "title": "exceptions", "description": "d",
                "type": "functional", "priority": "P0",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": status,
                "exceptions": exceptions,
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
        v1_artifacts = boundary_artifacts("v1")
        v2_artifacts = boundary_artifacts("v2")
        self.assertNotEqual(
            v1_artifacts["requirement_ir"]["requirements"][0]["source_refs"][0]["version"],
            v2_artifacts["requirement_ir"]["requirements"][0]["source_refs"][0]["version"],
        )
        v1 = derive_obligations(v1_artifacts, CATALOG)
        v2 = derive_obligations(v2_artifacts, CATALOG)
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

    def test_mixed_boundaries_do_not_cross_dimensions(self):
        artifacts = requirement_with_boundaries([
            {"id": "BND-DEC", "field": "price", "value_type": "decimal",
             "precision": 2},
            {"id": "BND-LEN", "field": "name", "value_type": "string",
             "min_length": 1, "max_length": 10},
        ])
        obligations = derive_obligations(artifacts, CATALOG)
        length_fields = {
            o["target"]["field"] for o in obligations
            if o["family"] == "boundary" and o["dimension_id"] == "LENGTH"
        }
        decimal_fields = {
            o["target"]["field"] for o in obligations
            if o["family"] == "boundary" and o["dimension_id"] == "DECIMAL"
        }
        self.assertEqual(length_fields, {"name"})
        self.assertEqual(decimal_fields, {"price"})
        for obligation in obligations:
            if (
                obligation["family"] == "boundary"
                and obligation["dimension_id"] in {"LENGTH", "DECIMAL"}
            ):
                self.assertEqual(obligation["status"], "uncovered")

    def test_fractional_boundary_step_stays_in_range(self):
        artifacts = requirement_with_boundary({
            "id": "BND-F", "field": "rate", "value_type": "decimal",
            "min": 0.5, "max": 1.0,
            "inclusive_min": True, "inclusive_max": True,
        })
        by_item = {
            o["coverage_item"]: o
            for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "boundary" and o["dimension_id"] == "BVA"
        }
        self.assertEqual(
            by_item["min"]["expected_values"]["boundary_value"], 0.5
        )
        self.assertEqual(
            by_item["max"]["expected_values"]["boundary_value"], 1.0
        )
        for item in ("min_inside", "max_inside"):
            value = by_item[item]["expected_values"]["boundary_value"]
            self.assertGreaterEqual(value, 0.5)
            self.assertLessEqual(value, 1.0)
        for item in ("min_outside", "max_outside"):
            self.assertEqual(by_item[item]["status"], "uncovered")

    def test_degenerate_boundary_derived_values_are_pending(self):
        artifacts = requirement_with_boundary({
            "id": "BND-D", "field": "amount", "value_type": "integer",
            "min": 5, "max": 5,
            "inclusive_min": True, "inclusive_max": True,
        })
        by_item = {
            o["coverage_item"]: o
            for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "boundary" and o["dimension_id"] == "BVA"
        }
        self.assertEqual(
            by_item["min"]["expected_values"]["boundary_value"], 5
        )
        self.assertEqual(
            by_item["max"]["expected_values"]["boundary_value"], 5
        )
        for item in (
            "min_inside", "min_outside", "max_inside", "max_outside",
        ):
            self.assertEqual(by_item[item]["status"], "pending")
            self.assertTrue(by_item[item].get("question"))
            self.assertNotIn(
                "boundary_value", by_item[item].get("expected_values", {})
            )

    def test_zero_boundary_value_is_kept_with_equals(self):
        artifacts = requirement_with_boundary({
            "id": "BND-Z", "field": "amount", "value_type": "integer",
            "min": 0, "max": 100,
            "inclusive_min": True, "inclusive_max": True,
        })
        min_obligation = next(
            o for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "boundary"
            and o["dimension_id"] == "BVA"
            and o["coverage_item"] == "min"
        )
        self.assertEqual(
            min_obligation["expected_values"],
            {"boundary_field": "amount", "boundary_value": 0},
        )
        matches = {
            item["field"]: item["match"]
            for item in min_obligation["required_evidence"]
        }
        self.assertEqual(matches["boundary_value"], "equals")

    def test_camelcase_length_aliases_are_detected(self):
        artifacts = requirement_with_boundary({
            "id": "BND-CAMEL", "field": "name", "value_type": "string",
            "minLength": 2, "maxLength": 8,
        })
        obligations = derive_obligations(artifacts, CATALOG)
        length = {
            o["coverage_item"]: o for o in obligations
            if o["family"] == "boundary" and o["dimension_id"] == "LENGTH"
        }
        self.assertEqual(
            set(length), {"min_length", "max_length", "max_length_plus_one"}
        )
        self.assertEqual(
            length["min_length"]["expected_values"]["boundary_value"], 2
        )
        self.assertEqual(
            length["max_length"]["expected_values"]["boundary_value"], 8
        )
        self.assertEqual(
            length["max_length_plus_one"]["expected_values"]["boundary_value"], 9
        )
        bva = {
            o["coverage_item"] for o in obligations
            if o["family"] == "boundary" and o["dimension_id"] == "BVA"
        }
        self.assertEqual(bva, {
            "min", "min_inside", "min_outside",
            "max", "max_inside", "max_outside",
        })

    def test_timeout_exception_is_pending(self):
        obligations = derive_obligations(
            exception_artifacts(["request timeout"]), CATALOG
        )
        timeout = [
            o for o in obligations
            if o["family"] == "exception" and o["dimension_id"] == "TIMEOUT"
        ]
        self.assertEqual(len(timeout), 1)
        self.assertEqual(timeout[0]["status"], "pending")
        self.assertTrue(timeout[0].get("question"))

    def test_unclassifiable_exception_is_null_pending(self):
        obligations = derive_obligations(
            exception_artifacts(["unexpected behavior"]), CATALOG
        )
        null = [
            o for o in obligations
            if o["family"] == "exception" and o["dimension_id"] == "NULL"
        ]
        self.assertEqual(len(null), 1)
        self.assertEqual(null[0]["status"], "pending")
        self.assertTrue(null[0].get("question"))

    def test_classifiable_non_threshold_exception_is_uncovered(self):
        obligations = derive_obligations(
            exception_artifacts(["malformed payload"]), CATALOG
        )
        format_obligations = [
            o for o in obligations
            if o["family"] == "exception" and o["dimension_id"] == "FORMAT"
        ]
        self.assertEqual(len(format_obligations), 1)
        self.assertEqual(format_obligations[0]["status"], "uncovered")

    def test_business_rule_exception_target_key(self):
        artifacts = {
            "business_rule_ir": {
                "rules": [{
                    "id": "BR-EXC", "content": "network rule",
                    "source_refs": SOURCE, "confidence": 1.0,
                    "status": "active",
                    "exceptions": ["network offline"],
                }]
            }
        }
        obligations = derive_obligations(artifacts, CATALOG)
        network = [
            o for o in obligations
            if o["family"] == "exception" and o["dimension_id"] == "NETWORK"
        ]
        self.assertEqual(len(network), 1)
        self.assertEqual(network[0]["target"], {
            "type": "business_rule", "id": "BR-EXC",
            "condition": 0, "exception": "network offline",
        })
        self.assertEqual(
            typed_target_key(network[0]["target"]),
            "business_rule:BR-EXC|condition=0|exception=network offline",
        )
        self.assertEqual(network[0]["status"], "uncovered")

    def test_deprecated_rule_exception_is_excluded(self):
        artifacts = {
            "business_rule_ir": {
                "rules": [{
                    "id": "BR-EXC", "content": "network rule",
                    "source_refs": SOURCE, "confidence": 1.0,
                    "status": "deprecated",
                    "exceptions": ["network offline"],
                }]
            }
        }
        obligations = derive_obligations(artifacts, CATALOG)
        self.assertFalse(
            any(o["target"].get("id") == "BR-EXC" for o in obligations)
        )

    def test_empty_string_exception_is_pending_not_dropped(self):
        obligations = derive_obligations(
            exception_artifacts([""]), CATALOG
        )
        null = [
            o for o in obligations
            if o["family"] == "exception" and o["dimension_id"] == "NULL"
        ]
        self.assertEqual(len(null), 1)
        self.assertEqual(null[0]["status"], "pending")
        self.assertTrue(null[0].get("question"))


def state_artifacts():
    return {
        "test_model_ir": {"models": [{
            "id": "TM-STATE", "type": "state_transition",
            "description": "order lifecycle",
            "states": ["CREATED", "PAID", "CANCELLED"],
            "transitions": [
                {"id": "TR-1", "from_state": "CREATED", "event": "PAY",
                 "to_state": "PAID", "side_effects": []},
                {"id": "TR-2", "from_state": "PAID", "event": "CANCEL",
                 "to_state": "CANCELLED", "side_effects": ["refund"]},
            ],
        }]},
        "requirement_ir": {"requirements": [{
            "id": "REQ-STATE", "title": "order", "description": "d",
            "type": "functional", "priority": "P1",
            "acceptance_criteria": ["ok"], "source_refs": SOURCE,
            "trust_level": "explicit_requirement", "confidence": 1.0,
            "status": "active", "states": ["CREATED", "PAID", "CANCELLED"],
        }]},
    }


class StateDecisionPermissionTest(unittest.TestCase):
    def test_all_states_transitions_and_invalid_transitions(self):
        obligations = derive_obligations(state_artifacts(), CATALOG)
        items = {o["coverage_item"] for o in obligations if o["family"] == "state"}
        self.assertTrue({"state", "transition_valid", "transition_invalid"} <= items)
        invalid = [
            o for o in obligations
            if o["family"] == "state" and o["coverage_item"] == "transition_invalid"
        ]
        self.assertGreaterEqual(len(invalid), 3)  # 每个状态 × 每个事件

    def test_state_invalid_transition_has_null_target(self):
        obligations = derive_obligations(state_artifacts(), CATALOG)
        invalid = [
            o for o in obligations
            if o["family"] == "state" and o["coverage_item"] == "transition_invalid"
        ]
        self.assertTrue(invalid)
        for obligation in invalid:
            self.assertIn("to_state", obligation["expected_values"])
            self.assertIsNone(obligation["expected_values"]["to_state"])
            self.assertEqual(obligation["status"], "uncovered")

    def test_state_with_states_but_no_transitions_is_pending(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-ONLY-STATES", "type": "state_transition",
                "description": "partial", "states": ["A", "B"],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        for item in (
            "transition_valid", "transition_invalid", "transition_pair",
            "guard", "side_effect", "terminal", "round_trip",
        ):
            matched = [
                o for o in obligations
                if o["family"] == "state" and o["coverage_item"] == item
            ]
            self.assertEqual(len(matched), 1, item)
            self.assertEqual(matched[0]["status"], "pending")
            self.assertTrue(matched[0].get("question"))
        states = [
            o for o in obligations
            if o["family"] == "state" and o["coverage_item"] == "state"
        ]
        self.assertEqual(len(states), 2)

    def test_permission_matrix_includes_other_owner(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-PERM", "type": "role_permission",
                "description": "cancel order",
                "roles": ["CLERK", "CUSTOMER"],
                "permissions": [{
                    "role": "CLERK", "action": "cancelOrder",
                    "resource": "order", "ownership": "other",
                    "effect": "deny",
                }],
            }]},
            "requirement_ir": {"requirements": [{
                "id": "REQ-PERM", "title": "cancel", "description": "d",
                "type": "functional", "priority": "P0",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active", "roles": ["CLERK", "CUSTOMER"],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        perm = [o for o in obligations if o["family"] == "permission"]
        self.assertTrue(any(o["coverage_item"] == "deny_other" for o in perm))

    def test_permission_role_without_declaration_defaults_to_deny(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-PERM-DENY", "type": "role_permission",
                "description": "no declarations", "roles": ["CLERK"],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        denies = [
            o for o in obligations
            if o["family"] == "permission" and o["coverage_item"] == "deny"
        ]
        self.assertEqual(len(denies), 1)
        self.assertEqual(
            denies[0]["expected_values"]["expected_result"], "deny"
        )
        self.assertEqual(denies[0]["expected_values"]["role"], "CLERK")

    def test_decision_table_rules_are_one_obligation_each(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-DEC", "type": "decision_table",
                "description": "discount",
                "conditions": [{"name": "vip", "values": [True, False]}],
                "rules": [
                    {"id": "R-1", "when": {"vip": True}, "actions": ["discount"]},
                    {"id": "R-2", "when": {"vip": False}, "actions": ["no_discount"]},
                ],
            }]},
            "requirement_ir": {"requirements": [{
                "id": "REQ-DEC", "title": "discount", "description": "d",
                "type": "functional", "priority": "P2",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        rules = {
            o["target"]["rule"] for o in obligations
            if o["family"] == "decision" and o["coverage_item"] == "rule"
        }
        self.assertEqual(rules, {"R-1", "R-2"})

    def test_decision_impossible_and_conflict_are_derived(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-DEC-C", "type": "decision_table",
                "description": "gap",
                "conditions": [{"name": "vip", "values": [True, False]}],
                "rules": [
                    {"id": "R-1", "when": {"vip": True}, "actions": ["a"]},
                    {"id": "R-2", "when": {"vip": True}, "actions": ["b"]},
                ],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        impossible = [
            o for o in obligations
            if o["family"] == "decision" and o["coverage_item"] == "impossible"
        ]
        conflicts = [
            o for o in obligations
            if o["family"] == "decision" and o["coverage_item"] == "conflict"
        ]
        self.assertEqual(len(impossible), 1)
        self.assertEqual(
            impossible[0]["expected_values"]["condition_values"],
            {"vip": False},
        )
        self.assertEqual(len(conflicts), 1)
        self.assertEqual(
            conflicts[0]["expected_values"]["condition_values"],
            {"vip": True},
        )
