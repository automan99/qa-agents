import unittest

from tools.atd.impact import propagate_impact


def assets() -> dict:
    return {
        "test_point_ir": {
            "test_points": [
                {"id": "TP-1", "module": "order"},
                {"id": "TP-2", "module": "payment"},
            ]
        },
        "test_case_ir": {
            "test_cases": [
                {"case_id": "TC-1", "module": "order"},
                {"case_id": "TC-2", "module": "payment"},
            ]
        },
    }


def traceability(edges: list[dict]) -> dict:
    return {"nodes": [], "edges": edges}


def change(entity_id: str = "BR-1", change_type: str = "MODIFY") -> dict:
    return {
        "changes": [
            {
                "change_id": "CHG-1",
                "entity_id": entity_id,
                "change_type": change_type,
            }
        ]
    }


class ImpactPropagationTest(unittest.TestCase):
    def test_propagates_rule_to_point_to_case(self):
        edges = [
            {"from": "TP-1", "to": "BR-1", "relation": "VALIDATED_BY"},
            {"from": "TC-1", "to": "TP-1", "relation": "VALIDATED_BY"},
        ]
        result = propagate_impact(change(), traceability(edges), assets())
        affected = {item["asset_id"]: item for item in result["affected_assets"]}
        self.assertIn("TP-1", affected)
        self.assertIn("TC-1", affected)
        self.assertEqual(affected["TP-1"]["impact_level"], "HIGH")
        self.assertEqual(affected["TC-1"]["impact_level"], "MEDIUM")
        self.assertEqual(affected["TC-1"]["path"], ["BR-1", "TP-1", "TC-1"])

    def test_stops_at_module_boundary(self):
        edges = [
            {"from": "TP-1", "to": "BR-1", "relation": "VALIDATED_BY"},
            {"from": "TC-2", "to": "TP-1", "relation": "VALIDATED_BY"},
        ]
        result = propagate_impact(change(), traceability(edges), assets())
        affected = {item["asset_id"] for item in result["affected_assets"]}
        self.assertIn("TP-1", affected)
        self.assertNotIn("TC-2", affected)

    def test_respects_max_depth(self):
        edges = [
            {"from": "TP-1", "to": "BR-1", "relation": "VALIDATED_BY"},
            {"from": "TC-1", "to": "TP-1", "relation": "VALIDATED_BY"},
        ]
        result = propagate_impact(
            change(), traceability(edges), assets(), max_depth=1
        )
        affected = {item["asset_id"] for item in result["affected_assets"]}
        self.assertEqual(affected, {"TP-1"})

    def test_delete_marks_dependents_obsolete(self):
        edges = [
            {"from": "TP-1", "to": "BR-1", "relation": "VALIDATED_BY"},
        ]
        result = propagate_impact(
            change(change_type="DELETE"), traceability(edges), assets()
        )
        affected = {item["asset_id"]: item for item in result["affected_assets"]}
        self.assertEqual(affected["TP-1"]["impact_type"], "OBSOLETE")

    def test_add_marks_dependents_add_required(self):
        edges = [
            {"from": "TP-1", "to": "BR-1", "relation": "VALIDATED_BY"},
        ]
        result = propagate_impact(
            change(change_type="ADD"), traceability(edges), assets()
        )
        affected = {item["asset_id"]: item for item in result["affected_assets"]}
        self.assertEqual(affected["TP-1"]["impact_type"], "ADD_REQUIRED")


if __name__ == "__main__":
    unittest.main()
