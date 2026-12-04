import unittest

from tools.atd.gate import check_gate


class GateTest(unittest.TestCase):
    def test_g1_blocks_missing_source_refs(self):
        artifacts = {
            "requirement_ir": {"requirements": [{"id": "REQ-1", "source_refs": []}]}
        }
        result = check_gate("G1", artifacts)
        self.assertEqual(result["status"], "fail")
        self.assertTrue(any("source_refs" in b for b in result["blockers"]))

    def test_g1_blocks_unresolved_conflict(self):
        artifacts = {
            "requirement_ir": {"requirements": []},
            "conflict_ir": {
                "conflicts": [{"id": "CF-1", "status": "open"}],
            },
        }
        result = check_gate("G1", artifacts)
        self.assertEqual(result["status"], "fail")

    def test_g4_blocks_case_without_expected_results(self):
        artifacts = {
            "requirement_ir": {"requirements": [{"id": "REQ-1"}]},
            "test_point_ir": {
                "test_points": [{"id": "TP-1", "requirement_ids": ["REQ-1"]}]
            },
            "test_case_ir": {
                "test_cases": [
                    {
                        "case_id": "TC-1",
                        "test_point_ids": ["TP-1"],
                        "requirement_ids": ["REQ-1"],
                        "expected_results": [],
                    }
                ]
            },
        }
        result = check_gate("G4", artifacts)
        self.assertEqual(result["status"], "fail")

    def test_g4_passes_complete_case(self):
        artifacts = {
            "requirement_ir": {
                "requirements": [{"id": "REQ-1", "priority": "P0"}]
            },
            "test_point_ir": {
                "test_points": [{"id": "TP-1", "requirement_ids": ["REQ-1"]}]
            },
            "test_case_ir": {
                "test_cases": [
                    {
                        "case_id": "TC-1",
                        "test_point_ids": ["TP-1"],
                        "requirement_ids": ["REQ-1"],
                        "expected_results": ["rejected"],
                        "source_refs": [{"document": "PRD-001#1"}],
                        "preconditions": ["user is logged in"],
                        "test_data": [{"amount": 199.99}],
                        "steps": ["submit the order"],
                    }
                ]
            },
            "review_report": {
                "verdict": "pass",
                "review_status": "complete",
                "blockers": [],
                "score": 95,
            },
        }
        result = check_gate("G4", artifacts)
        self.assertEqual(result["status"], "pass")


if __name__ == "__main__":
    unittest.main()
