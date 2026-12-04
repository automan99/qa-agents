import unittest

from tools.atd.gate import check_gate


def strategy(**overrides):
    data = {
        "strategy_id": "STR-1",
        "scope": {"in_scope": ["order"], "out_of_scope": []},
        "objectives": ["verify minimum amount"],
        "risk_level": "HIGH",
        "test_dimensions": ["functional"],
        "methods": [
            {
                "name": "boundary-value",
                "rationale": "numeric minimum 200",
                "risks_covered": ["REQ-1"],
            }
        ],
        "coverage_targets": {"requirements": "100%"},
        "key_scenarios": ["199.99 rejected"],
        "inapplicable_methods": [],
        "pending_items": [],
    }
    data.update(overrides)
    return data


class GateM1Test(unittest.TestCase):
    def test_g2_passes_complete_strategy(self):
        result = check_gate("G2", {"strategy_ir": strategy()})
        self.assertEqual(result["status"], "pass")

    def test_g2_blocks_method_without_rationale(self):
        data = strategy(
            methods=[
                {"name": "boundary-value", "rationale": "", "risks_covered": []}
            ]
        )
        result = check_gate("G2", {"strategy_ir": data})
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("rationale" in b for b in result["blockers"]))

    def test_g2_blocks_missing_scope(self):
        data = strategy(scope={"in_scope": [], "out_of_scope": []})
        result = check_gate("G2", {"strategy_ir": data})
        self.assertEqual(result["status"], "fail")

    def test_g3_blocks_p0_requirement_without_test_point(self):
        artifacts = {
            "requirement_ir": {
                "requirements": [{"id": "REQ-1", "priority": "P0"}]
            },
            "test_point_ir": {"test_points": []},
        }
        result = check_gate("G3", artifacts)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("没有测试点" in b for b in result["blockers"]))

    def test_g3_blocks_numeric_boundary_without_boundary_point(self):
        artifacts = {
            "requirement_ir": {
                "requirements": [
                    {
                        "id": "REQ-1",
                        "priority": "P1",
                        "boundaries": [{"field": "amount", "min": 200}],
                    }
                ]
            },
            "test_point_ir": {
                "test_points": [
                    {
                        "id": "TP-1",
                        "requirement_ids": ["REQ-1"],
                        "category": "positive",
                    }
                ]
            },
        }
        result = check_gate("G3", artifacts)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("边界" in b for b in result["blockers"]))

    def test_g3_blocks_role_without_permission_point(self):
        artifacts = {
            "requirement_ir": {
                "requirements": [
                    {
                        "id": "REQ-1",
                        "priority": "P1",
                        "roles": ["普通用户"],
                    }
                ]
            },
            "test_point_ir": {
                "test_points": [
                    {
                        "id": "TP-1",
                        "requirement_ids": ["REQ-1"],
                        "category": "positive",
                    }
                ]
            },
        }
        result = check_gate("G3", artifacts)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("权限" in b for b in result["blockers"]))

    def test_g3_passes_covered_boundary_and_role(self):
        artifacts = {
            "requirement_ir": {
                "requirements": [
                    {
                        "id": "REQ-1",
                        "priority": "P0",
                        "boundaries": [{"field": "amount", "min": 200}],
                        "roles": ["普通用户"],
                    }
                ]
            },
            "test_point_ir": {
                "test_points": [
                    {
                        "id": "TP-1",
                        "requirement_ids": ["REQ-1"],
                        "category": "boundary",
                    },
                    {
                        "id": "TP-2",
                        "requirement_ids": ["REQ-1"],
                        "category": "permission",
                    },
                ]
            },
        }
        result = check_gate("G3", artifacts)
        self.assertEqual(result["status"], "pass")


if __name__ == "__main__":
    unittest.main()
