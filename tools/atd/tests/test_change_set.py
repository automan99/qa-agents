import unittest

from tools.atd.change_set import build_change_set


class ChangeSetTest(unittest.TestCase):
    def test_classifies_unchanged_modified_added_obsolete(self):
        base = {
            "TC-1": {"title": "old"},
            "TC-2": {"title": "same"},
            "TC-3": {"title": "remove"},
        }
        candidate = {
            "TC-1": {"title": "new"},
            "TC-2": {"title": "same"},
            "TC-4": {"title": "add"},
        }
        result = build_change_set(base, candidate, {"affected_assets": []})
        actions = {item["asset_id"]: item["action"] for item in result["changes"]}
        self.assertEqual(
            actions,
            {
                "TC-1": "MODIFIED",
                "TC-2": "UNCHANGED",
                "TC-3": "OBSOLETE",
                "TC-4": "ADDED",
            },
        )
        self.assertEqual(result["review_status"], "PENDING")

    def test_impact_review_required_overrides(self):
        base = {"TC-1": {"title": "old"}}
        candidate = {"TC-1": {"title": "new"}}
        impact = {
            "affected_assets": [
                {"asset_id": "TC-1", "impact_type": "REVIEW_REQUIRED"}
            ]
        }
        result = build_change_set(base, candidate, impact)
        self.assertEqual(result["changes"][0]["action"], "REVIEW_REQUIRED")

    def test_impact_obsolete_marks_existing_asset(self):
        base = {"TC-1": {"title": "old"}}
        candidate = {"TC-1": {"title": "old"}}
        impact = {
            "affected_assets": [{"asset_id": "TC-1", "impact_type": "OBSOLETE"}]
        }
        result = build_change_set(base, candidate, impact)
        self.assertEqual(result["changes"][0]["action"], "OBSOLETE")

    def test_add_required_maps_to_review_required(self):
        base = {"TC-1": {"title": "same"}}
        candidate = {"TC-1": {"title": "same"}}
        impact = {
            "affected_assets": [
                {"asset_id": "TC-1", "impact_type": "ADD_REQUIRED"}
            ]
        }
        result = build_change_set(base, candidate, impact)
        self.assertEqual(result["changes"][0]["action"], "REVIEW_REQUIRED")


if __name__ == "__main__":
    unittest.main()
