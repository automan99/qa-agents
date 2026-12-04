import unittest
from pathlib import Path

from tools.atd.coverage import (
    covered_tuples,
    derive_obligations,
    extract_parameters,
    generate_tuples,
    load_catalog,
    typed_target_key,
)
from tools.atd.validate import validate_artifact

ROOT = Path(__file__).resolve().parents[3]
CATALOG = load_catalog(ROOT / "coverage" / "catalog.yaml")
SCHEMAS = ROOT / "schemas"
SOURCE = [{"document": "PRD-1", "version": "v1", "section": "1"}]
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


def interface_artifacts():
    return {
        "interface_ir": {
            "interfaces": [{
                "id": "IF-1",
                "operation_id": "IF-ORDER-API.createOrder",
                "method": "POST",
                "path": "/orders",
                "parameters": [
                    {"name": "amount", "in": "body", "required": True,
                     "schema": {"type": "number", "minimum": 0.01, "maximum": 100000}},
                ],
                "responses": ["200", "400", "500"],
                "response_details": {
                    "200": {"description": "ok"},
                    "400": {"description": "bad request"},
                    "500": {"description": "server error"},
                },
                "source_refs": SOURCE,
            }],
        },
        "requirement_ir": {"requirements": [{
            "id": "REQ-IF", "title": "create order", "description": "d",
            "type": "functional", "priority": "P0",
            "acceptance_criteria": ["ok"], "source_refs": SOURCE,
            "trust_level": "explicit_requirement", "confidence": 1.0,
            "status": "active",
            "interfaces": [{"operation_id": "IF-ORDER-API.createOrder",
                            "method": "POST", "path": "/orders"}],
        }]},
    }


class DataInterfaceTest(unittest.TestCase):
    def test_interface_operation_and_status_codes(self):
        obligations = derive_obligations(interface_artifacts(), CATALOG)
        items = {o["coverage_item"] for o in obligations if o["family"] == "interface"}
        self.assertTrue({"operation", "parameter_required", "status_2xx",
                         "status_4xx", "status_5xx"} <= items)

    def test_interface_missing_response_produces_pending(self):
        artifacts = interface_artifacts()
        artifacts["interface_ir"]["interfaces"][0]["responses"].remove("400")
        artifacts["interface_ir"]["interfaces"][0]["response_details"].pop("400")
        obligations = derive_obligations(artifacts, CATALOG)
        missing_4xx = [
            o for o in obligations
            if o["family"] == "interface" and o["dimension_id"] == "STATUS-4XX"
        ]
        self.assertTrue(missing_4xx)
        self.assertEqual(
            {o["coverage_item"] for o in missing_4xx}, {"status_4xx"}
        )
        self.assertTrue(all(o["status"] == "pending" for o in missing_4xx))
        self.assertTrue(all(o.get("question") for o in missing_4xx))

    def test_data_crud_and_constraints(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-DATA", "type": "data_relation",
                "description": "order entity",
                "entities": [{
                    "name": "order",
                    "fields": ["id", "amount"],
                    "constraints": [
                        {"type": "unique", "field": "order_no"},
                        {"type": "required", "field": "amount"},
                    ],
                }],
            }]},
            "requirement_ir": {"requirements": [{
                "id": "REQ-DATA", "title": "order data", "description": "d",
                "type": "functional", "priority": "P1",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
                "data_constraints": [{
                    "id": "DC-1", "entity": "order", "field": "order_no",
                    "constraint": "unique",
                }],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        items = {o["coverage_item"] for o in obligations if o["family"] == "data"}
        self.assertTrue({"create", "read", "update", "delete",
                         "unique", "required"} <= items)

    def test_collection_boundary_is_not_empty_for_data_entity(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-COLL", "type": "data_relation",
                "entities": [{
                    "name": "order", "fields": ["id", "amount"],
                    "max_items": 5,
                }],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG, tier_override="CRITICAL")
        collection = {
            o["coverage_item"]: o for o in obligations
            if o["family"] == "boundary" and o["dimension_id"] == "COLLECTION"
        }
        self.assertEqual(
            set(collection), {"empty", "single", "max", "max_plus_one"}
        )
        self.assertEqual(
            collection["max"]["expected_values"]["boundary_value"], 5
        )
        self.assertEqual(
            collection["max_plus_one"]["expected_values"]["boundary_value"], 6
        )


class QualityTimeI18nTest(unittest.TestCase):
    def test_performance_without_threshold_is_pending(self):
        artifacts = {
            "requirement_ir": {"requirements": [{
                "id": "REQ-PERF", "title": "fast", "description": "respond quickly",
                "type": "nonfunctional", "priority": "P1",
                "acceptance_criteria": ["fast"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        perf = [o for o in obligations if o["family"] == "quality"]
        self.assertTrue(any(o["status"] == "pending" for o in perf))

    def test_timezone_missing_is_pending(self):
        artifacts = {
            "requirement_ir": {"requirements": [{
                "id": "REQ-TIME", "title": "expiry", "description": "expires",
                "type": "functional", "priority": "P1",
                "acceptance_criteria": ["expires"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
                "temporal_fields": [{"field": "expire_at", "format": "ISO-8601",
                                     "timezone": "unknown"}],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        self.assertTrue(any(
            o["family"] == "time" and o["status"] == "pending"
            for o in obligations
        ))

    def test_parameter_model_generates_pairwise_tuples(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-PARAMS", "type": "parameter_model",
                "description": "checkout",
                "parameters": [
                    {"name": "channel", "levels": ["web", "app", "api"]},
                    {"name": "currency", "levels": ["CNY", "USD"]},
                    {"name": "vip", "levels": [True, False]},
                ],
                "constraints": [],
                "strength": 2,
            }]},
            "requirement_ir": {"requirements": [{
                "id": "REQ-PARAM", "title": "checkout", "description": "d",
                "type": "functional", "priority": "P1",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        tuple_obligations = [o for o in obligations if o["family"] == "data"
                             and o["coverage_item"].startswith("tuple:")]
        self.assertGreater(len(tuple_obligations), 0)

    def test_extract_parameters_merges_interface_levels(self):
        parameters = extract_parameters({
            "interface_ir": {"interfaces": [{
                "id": "IF-P", "parameters": [
                    {"name": "channel", "schema": {"enum": ["web", "app"]}},
                    {"name": "currency", "enum": ["CNY", "USD"]},
                    {"name": "vip", "required": False},
                ],
            }]},
        })
        self.assertEqual(
            {factor["name"] for factor in parameters["factors"]},
            {"channel", "currency"},
        )

    def test_covered_tuples_requires_all_levels(self):
        parameters = {"factors": [
            {"name": "a", "levels": [1, 2]},
            {"name": "b", "levels": ["x", "y"]},
        ], "strength": 2}
        tuples = generate_tuples(parameters)
        covered = covered_tuples(
            [{"test_data": {"a": 2, "b": "y"}}, {"test_data": {"a": 1}}],
            tuples,
        )
        expected = {
            item["index"] for item in tuples
            if item["values"] == {"a": 2, "b": "y"}
        }
        self.assertEqual(covered, expected)


class ReviewFixTest(unittest.TestCase):
    def test_data_mutation_pending_confirmation_is_pending(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-DATA-PENDING", "type": "data_relation",
                "description": "pending", "status": "pending_confirmation",
                "entities": [{
                    "name": "order", "fields": ["id"],
                    "operations": [{"name": "createOrder", "method": "POST"}],
                }],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        idempotency = [
            o for o in obligations
            if o["family"] == "data" and o["dimension_id"] == "IDEMPOTENCY"
        ]
        self.assertTrue(idempotency)
        for obligation in idempotency:
            self.assertEqual(obligation["status"], "pending")
            self.assertTrue(obligation.get("question"))

    def test_data_lifecycle_signal_pending_confirmation_is_pending(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-RET-PENDING", "type": "data_relation",
                "description": "pending", "status": "pending_confirmation",
                "entities": [{
                    "name": "order", "fields": ["id"], "retention_days": 30,
                }],
            }]},
        }
        retention = [
            o for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "data" and o["dimension_id"] == "RETENTION"
        ]
        self.assertTrue(retention)
        for obligation in retention:
            self.assertEqual(obligation["status"], "pending")
            self.assertTrue(obligation.get("question"))

    def test_quality_pending_confirmation_is_pending(self):
        artifacts = {
            "requirement_ir": {"requirements": [{
                "id": "REQ-Q-PENDING", "title": "perf", "description": "d",
                "type": "nonfunctional", "priority": "P1",
                "acceptance_criteria": ["fast"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "pending_confirmation",
                "performance": {"response_time_ms": 100},
            }]},
        }
        perf = [
            o for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "quality" and o["dimension_id"] == "PERF"
        ]
        self.assertTrue(perf)
        for obligation in perf:
            self.assertEqual(obligation["status"], "pending")
            self.assertTrue(obligation.get("question"))

    def test_security_pending_confirmation_is_pending(self):
        artifacts = {
            "requirement_ir": {"requirements": [{
                "id": "REQ-S-PENDING", "title": "secure", "description": "d",
                "type": "functional", "priority": "P1",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "pending_confirmation",
                "security": {"authn": True},
            }]},
        }
        security = [
            o for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "security"
        ]
        self.assertTrue(security)
        for obligation in security:
            self.assertEqual(obligation["status"], "pending")
            self.assertTrue(obligation.get("question"))

    def test_time_pending_confirmation_is_pending(self):
        artifacts = {
            "requirement_ir": {"requirements": [{
                "id": "REQ-T-PENDING", "title": "time", "description": "d",
                "type": "functional", "priority": "P1",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "pending_confirmation",
                "temporal_fields": [{
                    "field": "expire_at", "format": "ISO-8601", "timezone": "UTC",
                }],
            }]},
        }
        tz = [
            o for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "time" and o["dimension_id"] == "TZ"
        ]
        self.assertTrue(tz)
        for obligation in tz:
            self.assertEqual(obligation["status"], "pending")
            self.assertTrue(obligation.get("question"))

    def test_i18n_pending_confirmation_is_pending(self):
        artifacts = {
            "requirement_ir": {"requirements": [{
                "id": "REQ-I-PENDING", "title": "i18n", "description": "d",
                "type": "functional", "priority": "P1",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "pending_confirmation",
                "locale_fields": [{"field": "name", "unicode": True}],
            }]},
        }
        unicode_items = [
            o for o in derive_obligations(artifacts, CATALOG)
            if o["family"] == "i18n" and o["dimension_id"] == "UNICODE"
        ]
        self.assertTrue(unicode_items)
        for obligation in unicode_items:
            self.assertEqual(obligation["status"], "pending")
            self.assertTrue(obligation.get("question"))

    def test_interface_and_model_factors_are_merged(self):
        parameters = extract_parameters({
            "test_model_ir": {"models": [{
                "id": "TM-MERGE", "type": "parameter_model",
                "description": "d",
                "parameters": [{"name": "model_factor", "levels": [1, 2]}],
            }]},
            "interface_ir": {"interfaces": [{
                "id": "IF-MERGE",
                "parameters": [{"name": "iface_factor", "enum": ["a", "b"]}],
            }]},
        })
        self.assertEqual(
            {factor["name"] for factor in parameters["factors"]},
            {"model_factor", "iface_factor"},
        )
        self.assertEqual(parameters["source"], "parameter_model")

    def test_deprecated_interface_generates_no_obligations(self):
        artifacts = interface_artifacts()
        artifacts["interface_ir"]["interfaces"][0]["deprecated"] = True
        obligations = derive_obligations(artifacts, CATALOG)
        self.assertFalse(any(o["family"] == "interface" for o in obligations))

    def test_data_relation_without_entities_is_pending(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-NO-ENTITIES", "type": "data_relation",
                "description": "no entities",
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        data = [o for o in obligations if o["family"] == "data"]
        self.assertTrue(data)
        self.assertTrue(all(o["status"] == "pending" for o in data))
        self.assertTrue(all(o.get("question") for o in data))

    def test_all_obligations_have_source_refs(self):
        artifacts = {
            "test_model_ir": {"models": [
                {
                    "id": "TM-NOREF", "type": "data_relation",
                    "description": "d",
                    "entities": [{"name": "order", "fields": ["id"]}],
                },
                {
                    "id": "TM-PARAM-NOREF", "type": "parameter_model",
                    "description": "d",
                    "parameters": [
                        {"name": "a", "levels": [1, 2]},
                        {"name": "b", "levels": ["x", "y"]},
                    ],
                },
            ]},
            "requirement_ir": {"requirements": [{
                "id": "REQ-NOREF", "title": "no refs", "description": "d",
                "type": "functional", "priority": "P1",
                "temporal_fields": [{"field": "expire_at"}],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        self.assertTrue(obligations)
        for obligation in obligations:
            self.assertTrue(obligation["source_refs"], obligation["obligation_id"])

    def test_scalar_temporal_and_locale_fields_are_pending(self):
        artifacts = {
            "requirement_ir": {"requirements": [{
                "id": "REQ-SCALAR", "title": "scalar", "description": "d",
                "type": "functional", "priority": "P1",
                "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                "trust_level": "explicit_requirement", "confidence": 1.0,
                "status": "active",
                "temporal_fields": "expire_at",
                "locale_fields": "currency_code",
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        self.assertTrue(any(
            o["family"] == "time" and o["status"] == "pending"
            for o in obligations
        ))
        self.assertTrue(any(
            o["family"] == "i18n" and o["status"] == "pending"
            for o in obligations
        ))

    def test_parameter_model_schema_accepts_l4_fields(self):
        data = {
            **envelope("TM-IR-L4", "test_model_ir"),
            "models": [{
                "id": "TM-L4", "type": "parameter_model",
                "description": "checkout",
                "parameters": [
                    {"name": "channel", "levels": ["web", "app"]},
                    {"name": "currency", "levels": ["CNY", "USD"]},
                ],
                "strength": 2,
                "constraints": [],
            }],
        }
        errors = validate_artifact(
            data, SCHEMAS / "test-model-ir.schema.json", SCHEMAS
        )
        self.assertEqual(errors, [])




class TierPropagationTest(unittest.TestCase):
    def _requirement(self, requirement_id="REQ-1", priority="P0", **extra):
        return {
            "id": requirement_id, "title": "t", "description": "d",
            "type": "functional", "priority": priority,
            "acceptance_criteria": ["ok"], "source_refs": SOURCE,
            "trust_level": "explicit_requirement", "confidence": 1.0,
            "status": "active", **extra,
        }

    def test_state_model_inherits_source_requirement_tier(self):
        artifacts = {
            "requirement_ir": {"requirements": [self._requirement()]},
            "test_model_ir": {"models": [{
                "id": "TM-STATE", "type": "state_transition",
                "requirement_ids": ["REQ-1"],
                "states": ["NEW", "PAID"],
                "transitions": [{
                    "from_state": "NEW", "event": "PAY", "to_state": "PAID",
                }],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        state = [o for o in obligations if o["family"] == "state"]
        self.assertTrue(state)
        self.assertTrue(all(o["risk_level"] == "CRITICAL" for o in state))

    def test_interface_criticality_raises_tier(self):
        artifacts = {
            "requirement_ir": {"requirements": [
                self._requirement(priority="P3")
            ]},
            "interface_ir": {"interfaces": [{
                "id": "IF-1", "operation_id": "IF-1",
                "method": "GET", "path": "/orders",
                "responses": {"200": {"description": "ok"}},
                "requirement_ids": ["REQ-1"],
                "interface_criticality": "CRITICAL",
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        interface = [o for o in obligations if o["family"] == "interface"]
        self.assertTrue(interface)
        self.assertTrue(
            all(o["risk_level"] == "CRITICAL" for o in interface),
            {o["risk_level"] for o in interface},
        )

    def test_data_obligations_inherit_requirement_priority(self):
        artifacts = {
            "requirement_ir": {"requirements": [self._requirement(
                data_constraints=[{
                    "entity": "order", "field": "order_no",
                    "constraint": "unique",
                }]
            )]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        data = [o for o in obligations if o["family"] == "data"]
        self.assertTrue(data)
        self.assertTrue(all(o["risk_level"] == "CRITICAL" for o in data))

    def test_merge_risk_obligations_raises_and_adds(self):
        from tools.atd.coverage import build_ledger, merge_risk_obligations

        artifacts = {
            "requirement_ir": {"requirements": [
                self._requirement(priority="P1", boundaries=[{
                    "field": "amount", "min": 0, "max": 10,
                }])
            ]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        ledger = build_ledger(
            obligations, artifacts, catalog_version="1.0.0"
        )
        self.assertTrue(
            all(o["risk_level"] == "HIGH" for o in ledger["obligations"])
        )
        artifacts["risk_ir"] = {"risks": [{
            "id": "RISK-1", "level": "CRITICAL",
            "affected_requirements": ["REQ-1"],
        }]}
        merged, stats = merge_risk_obligations(ledger, artifacts, CATALOG)
        self.assertTrue(stats["raised"])
        self.assertTrue(
            all(o["risk_level"] == "CRITICAL" for o in merged["obligations"])
        )
        self.assertEqual(merged["summary"]["by_risk_tier"]["CRITICAL"]["total"],
                         len(merged["obligations"]))


class PermissionOwnershipTest(unittest.TestCase):
    def test_ownership_own_normalizes_to_owner_without_phantom_deny(self):
        artifacts = {
            "test_model_ir": {"models": [{
                "id": "TM-OWN", "type": "role_permission",
                "roles": ["CLERK"],
                "permissions": [{
                    "role": "CLERK", "action": "viewOrder",
                    "ownership": "own", "effect": "allow",
                }],
            }]},
        }
        obligations = derive_obligations(artifacts, CATALOG)
        items = {
            o["coverage_item"] for o in obligations
            if o["family"] == "permission"
        }
        self.assertIn("allow_owner", items)
        self.assertNotIn("deny", items)
        self.assertNotIn("deny_other", items)


class ExclusionTest(unittest.TestCase):
    def test_deprecated_sources_are_recorded_during_derivation(self):
        from tools.atd.coverage import build_ledger, collect_exclusions

        artifacts = {
            "requirement_ir": {"requirements": [
                {
                    "id": "REQ-OLD", "title": "old", "description": "d",
                    "type": "functional", "priority": "P0",
                    "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                    "trust_level": "explicit_requirement",
                    "confidence": 1.0, "status": "deprecated",
                },
                {
                    "id": "REQ-1", "title": "t", "description": "d",
                    "type": "functional", "priority": "P0",
                    "acceptance_criteria": ["ok"], "source_refs": SOURCE,
                    "trust_level": "explicit_requirement",
                    "confidence": 1.0, "status": "active",
                    "boundaries": [{"field": "amount", "min": 1}],
                },
            ]},
        }
        ledger = build_ledger(
            derive_obligations(artifacts, CATALOG),
            artifacts,
            catalog_version="1.0.0",
            exclusions=collect_exclusions(artifacts),
        )
        self.assertTrue(any(
            entry["row_id"] == "REQ-OLD" and entry["reason"] == "deprecated"
            for entry in ledger["exclusions"]
        ))
        self.assertFalse(any(
            (o.get("target") or {}).get("id") == "REQ-OLD"
            for o in ledger["obligations"]
        ))
