import unittest

from tools.atd.incremental_merge import merge_incremental_cases


class IncrementalMergeTest(unittest.TestCase):
    def test_modified_keeps_id_and_unaffected_stays_unchanged(self):
        baseline = [
            {"case_id": "TC-1", "title": "old1", "change_status": "UNCHANGED"},
            {"case_id": "TC-2", "title": "old2", "change_status": "UNCHANGED"},
        ]
        changed = [
            {"case_id": "TC-1", "title": "new1", "change_status": "MODIFIED"},
            {"case_id": "TC-3", "title": "new3", "change_status": "ADDED"},
        ]
        merged, errors = merge_incremental_cases(baseline, changed)
        self.assertEqual(errors, [])
        self.assertEqual([c["case_id"] for c in merged], ["TC-1", "TC-2", "TC-3"])
        self.assertEqual(merged[0]["title"], "new1")
        self.assertEqual(merged[1]["title"], "old2")
        self.assertEqual(merged[2]["title"], "new3")

    def test_modified_case_must_exist_in_baseline(self):
        merged, errors = merge_incremental_cases(
            [{"case_id": "TC-1"}],
            [{"case_id": "TC-9", "change_status": "MODIFIED"}],
        )
        self.assertEqual([c["case_id"] for c in merged], ["TC-1"])
        self.assertTrue(any("TC-9" in e for e in errors))

    def test_duplicate_changed_case_is_reported(self):
        merged, errors = merge_incremental_cases(
            [{"case_id": "TC-1"}],
            [
                {"case_id": "TC-1", "change_status": "MODIFIED"},
                {"case_id": "TC-1", "change_status": "MODIFIED"},
            ],
        )
        self.assertTrue(any("重复" in e for e in errors))

    def test_obsolete_case_is_preserved_and_marked(self):
        baseline = [{"case_id": "TC-1", "title": "old", "source_refs": ["X"]}]
        changed = [{"case_id": "TC-1", "change_status": "OBSOLETE"}]
        merged, errors = merge_incremental_cases(baseline, changed)
        self.assertEqual(errors, [])
        self.assertEqual(merged[0]["title"], "old")
        self.assertEqual(merged[0]["change_status"], "OBSOLETE")


if __name__ == "__main__":
    unittest.main()
