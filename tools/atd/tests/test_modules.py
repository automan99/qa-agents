import unittest

from tools.atd.modules import build_module_plan, group_test_points


class ModuleGroupingTest(unittest.TestCase):
    def test_groups_by_module_and_preserves_order(self):
        points = [
            {"id": "TP-1", "module": "order"},
            {"id": "TP-2", "module": "payment"},
            {"id": "TP-3", "module": "order"},
        ]
        self.assertEqual(
            group_test_points(points),
            {"order": ["TP-1", "TP-3"], "payment": ["TP-2"]},
        )

    def test_missing_module_is_unassigned(self):
        points = [{"id": "TP-1"}, {"module": "order"}]
        self.assertEqual(group_test_points(points), {"unassigned": ["TP-1"]})

    def test_malicious_module_is_sanitized(self):
        groups = group_test_points([{"id": "TP-1", "module": "../../etc"}])
        self.assertEqual(groups, {"etc": ["TP-1"]})
        self.assertTrue(all(".." not in module for module in groups))

    def test_empty_input(self):
        self.assertEqual(group_test_points([]), {})

    def test_module_plan_has_case_id_prefix(self):
        plan = build_module_plan(
            [
                {"id": "TP-1", "module": "order"},
                {"id": "TP-2", "module": "order"},
            ]
        )
        self.assertEqual(
            plan["modules"]["order"]["test_point_ids"], ["TP-1", "TP-2"]
        )
        self.assertEqual(plan["modules"]["order"]["case_id_prefix"], "TC-ORDER-")


if __name__ == "__main__":
    unittest.main()
