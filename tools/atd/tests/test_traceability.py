import unittest

from tools.atd.traceability import build_traceability


class TraceabilityTest(unittest.TestCase):
    def test_coverage_and_orphans(self):
        artifacts = {
            "requirement_ir": {"requirements": [{"id": "REQ-1"}]},
            "business_rule_ir": {
                "rules": [{"id": "BR-1", "requirement_ids": ["REQ-1"]}]
            },
            "test_point_ir": {
                "test_points": [
                    {"id": "TP-1", "requirement_ids": ["REQ-1"], "rule_ids": ["BR-1"]}
                ]
            },
            "test_case_ir": {
                "test_cases": [
                    {
                        "case_id": "TC-1",
                        "test_point_ids": ["TP-1"],
                        "requirement_ids": ["REQ-1"],
                    },
                    {
                        "case_id": "TC-2",
                        "test_point_ids": ["TP-404"],
                        "requirement_ids": ["REQ-1"],
                    },
                ]
            },
        }
        result = build_traceability(artifacts)
        self.assertEqual(result["coverage"]["requirements"]["covered"], 1)
        self.assertIn("TC-2", result["orphans"]["test_cases"])
        self.assertEqual(result["uncovered_requirements"], [])

    def test_missing_artifacts_do_not_raise(self):
        result = build_traceability({})
        self.assertEqual(result["coverage"]["requirements"]["total"], 0)
        self.assertEqual(result["orphans"]["test_cases"], [])


if __name__ == "__main__":
    unittest.main()
