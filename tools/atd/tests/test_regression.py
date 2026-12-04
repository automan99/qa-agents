import unittest

from tools.atd.regression import verify_unaffected


class RegressionVerificationTest(unittest.TestCase):
    def test_passes_when_only_changed_cases_differ(self):
        baseline = [
            {"case_id": "TC-1", "title": "old"},
            {"case_id": "TC-2", "title": "same"},
        ]
        merged = [
            {"case_id": "TC-1", "title": "new"},
            {"case_id": "TC-2", "title": "same"},
        ]
        change_set = {
            "changes": [
                {"asset_id": "TC-1", "action": "MODIFIED"},
                {"asset_id": "TC-2", "action": "UNCHANGED"},
            ]
        }
        result = verify_unaffected(baseline, merged, change_set)
        self.assertEqual(result["status"], "pass")
        self.assertEqual(result["checked"], ["TC-2"])

    def test_fails_when_unaffected_case_changed(self):
        baseline = [
            {"case_id": "TC-1", "title": "old"},
            {"case_id": "TC-2", "title": "same"},
        ]
        merged = [
            {"case_id": "TC-1", "title": "new"},
            {"case_id": "TC-2", "title": "tampered"},
        ]
        change_set = {
            "changes": [
                {"asset_id": "TC-1", "action": "MODIFIED"},
                {"asset_id": "TC-2", "action": "UNCHANGED"},
            ]
        }
        result = verify_unaffected(baseline, merged, change_set)
        self.assertEqual(result["status"], "fail")
        self.assertEqual(result["unexpected"][0]["case_id"], "TC-2")

    def test_fails_when_unaffected_case_missing(self):
        result = verify_unaffected(
            [{"case_id": "TC-2", "title": "same"}],
            [],
            {"changes": [{"asset_id": "TC-2", "action": "UNCHANGED"}]},
        )
        self.assertEqual(result["status"], "fail")


if __name__ == "__main__":
    unittest.main()
