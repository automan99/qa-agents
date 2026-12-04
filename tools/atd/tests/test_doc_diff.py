import unittest

from tools.atd.doc_diff import classify_text_change, diff_documents


class ClassifyTextChangeTest(unittest.TestCase):
    def test_identical(self):
        self.assertEqual(classify_text_change("a\nb", "a\nb"), "NO_CHANGE")

    def test_format_only(self):
        self.assertEqual(
            classify_text_change("Hello world", "Hello   world\n"),
            "FORMAT_ONLY",
        )

    def test_real_text_change(self):
        self.assertEqual(
            classify_text_change("minimum 100", "minimum 200"),
            "TEXT_CHANGE",
        )

    def test_whitespace_removal_is_not_a_value_change(self):
        self.assertEqual(classify_text_change("1. 2", "1.2"), "TEXT_CHANGE")


class DiffDocumentsTest(unittest.TestCase):
    def test_identical_documents(self):
        text = "# Rule\nminimum 100"
        result = diff_documents(text, text)
        self.assertTrue(result["identical"])
        self.assertEqual(result["changes"], [])

    def test_modify_paragraph(self):
        result = diff_documents(
            "# Rule\nminimum 100",
            "# Rule\nminimum 200",
        )
        self.assertFalse(result["identical"])
        self.assertEqual(len(result["changes"]), 1)
        change = result["changes"][0]
        self.assertEqual(change["change_type"], "MODIFY")
        self.assertIn("100", change["old"])
        self.assertIn("200", change["new"])

    def test_format_only_diff(self):
        result = diff_documents("# Rule\nminimum   100", "# Rule\nminimum 100\n")
        self.assertFalse(result["identical"])
        self.assertEqual(result["changes"][0]["change_type"], "FORMAT_ONLY")

    def test_added_section(self):
        result = diff_documents(
            "# A\none",
            "# A\none\n\n# B\ntwo",
        )
        change = result["changes"][0]
        self.assertEqual(change["change_type"], "ADD")
        self.assertEqual(change["section"], "B")

    def test_deleted_section(self):
        result = diff_documents(
            "# A\none\n\n# B\ntwo",
            "# A\none",
        )
        change = result["changes"][0]
        self.assertEqual(change["change_type"], "DELETE")
        self.assertEqual(change["section"], "B")

    def test_inserting_paragraph_does_not_modify_following_blocks(self):
        result = diff_documents(
            "# A\none",
            "# B\ntwo\n\n# A\none",
        )
        self.assertEqual(len(result["changes"]), 1)
        self.assertEqual(result["changes"][0]["change_type"], "ADD")
        self.assertEqual(result["changes"][0]["section"], "B")


if __name__ == "__main__":
    unittest.main()
