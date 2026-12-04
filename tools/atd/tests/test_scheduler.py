import unittest
from pathlib import Path

from tools.atd.scheduler import build_plan, load_dag, ready_nodes

ROOT = Path(__file__).resolve().parents[3]
DAG = ROOT / "orchestration" / "dag" / "first-design.yaml"


class SchedulerTest(unittest.TestCase):
    def setUp(self):
        self.dag = load_dag(DAG)

    def test_ready_after_a1(self):
        ready = ready_nodes(self.dag, {"A1"})
        self.assertEqual([node["id"] for node in ready], ["A2"])

    def test_ready_after_a1_a2(self):
        ready = ready_nodes(self.dag, {"A1", "A2"})
        self.assertEqual([node["id"] for node in ready], ["A3"])

    def test_ready_after_a1_a2_a3(self):
        ready = ready_nodes(self.dag, {"A1", "A2", "A3"})
        self.assertEqual([node["id"] for node in ready], ["A4"])

    def test_ready_after_a4_through_a5(self):
        ready = ready_nodes(self.dag, {"A1", "A2", "A3", "A4"})
        self.assertEqual([node["id"] for node in ready], ["A4.5"])

    def test_ready_after_risk_exploration_is_reconciliation(self):
        ready = ready_nodes(
            self.dag, {"A1", "A2", "A3", "A4", "A4.5", "A5", "A6", "A7"}
        )
        self.assertEqual([node["id"] for node in ready], ["A5.5"])

    def test_risk_merge_runs_after_reconciliation(self):
        ready = ready_nodes(
            self.dag,
            {"A1", "A2", "A3", "A4", "A4.5", "A5", "A6", "A7", "A5.5"},
        )
        self.assertEqual([node["id"] for node in ready], ["A7.5"])

    def test_plan_respects_max_parallel(self):
        plan = build_plan(
            self.dag,
            {"A1", "A2", "A3", "A4", "A4.5", "A5"},
            max_parallel=1,
        )
        self.assertEqual(plan["ready"], ["A6"])
        self.assertEqual(plan["deferred"], ["A7"])

    def test_plan_groups_module_fan_out(self):
        plan = build_plan(
            self.dag,
            {"A1", "A2", "A3", "A4", "A4.5", "A5"},
            max_parallel=4,
        )
        self.assertEqual(plan["parallel_groups"]["modules"], ["A6", "A7"])

    def test_completed_phases_are_not_ready_again(self):
        ready = ready_nodes(
            self.dag, {"A1", "A2", "A3", "A4", "A4.5", "A5", "A6"}
        )
        self.assertEqual([node["id"] for node in ready], ["A7"])

    def test_plan_expands_module_fan_out_and_caps(self):
        plan = build_plan(
            self.dag,
            {"A1", "A2", "A3", "A4", "A4.5", "A5"},
            max_parallel=2,
            module_groups={
                "inventory": ["TP-1"],
                "order": ["TP-2"],
                "payment": ["TP-3"],
                "user": ["TP-4"],
            },
        )
        self.assertEqual(len(plan["ready"]), 2)
        self.assertTrue(all(item.startswith("A6:") for item in plan["ready"]))
        self.assertEqual(len(plan["deferred"]), 3)


if __name__ == "__main__":
    unittest.main()
