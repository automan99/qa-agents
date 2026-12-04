import unittest

from tools.atd.merge import merge_case_irs


class MergeCaseIrsTest(unittest.TestCase):
    def test_merges_and_preserves_order(self):
        artifacts = [
            {"test_cases": [{"case_id": "TC-1"}, {"case_id": "TC-2"}]},
            {"test_cases": [{"case_id": "TC-3"}]},
        ]
        merged, errors = merge_case_irs(artifacts)
        self.assertEqual(
            [case["case_id"] for case in merged["test_cases"]],
            ["TC-1", "TC-2", "TC-3"],
        )
        self.assertEqual(errors, [])

    def test_duplicate_case_id_is_reported_and_first_wins(self):
        artifacts = [
            {"test_cases": [{"case_id": "TC-1", "title": "first"}]},
            {"test_cases": [{"case_id": "TC-1", "title": "second"}]},
        ]
        merged, errors = merge_case_irs(artifacts)
        self.assertEqual(len(merged["test_cases"]), 1)
        self.assertEqual(merged["test_cases"][0]["title"], "first")
        self.assertTrue(any("重复" in error for error in errors))

    def test_missing_case_id_is_reported(self):
        merged, errors = merge_case_irs([{"test_cases": [{"title": "no id"}]}])
        self.assertEqual(merged["test_cases"], [])
        self.assertTrue(any("case_id" in error for error in errors))


if __name__ == "__main__":
    unittest.main()
