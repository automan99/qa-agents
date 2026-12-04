import tempfile
import unittest
from pathlib import Path

from tools.atd.init_run import init_run


class InitRunTest(unittest.TestCase):
    def test_creates_manifest_with_hashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("# PRD\nminimum 200", encoding="utf-8")
            run = init_run(root / ".atd", "P1", "RUN-1", [doc])
            self.assertTrue((run / "run.json").exists())
            manifest = (run / "inputs" / "manifest.json").read_text(encoding="utf-8")
            self.assertIn("prd.md", manifest)
            self.assertIn("sha256", manifest)

    def test_refuses_to_overwrite_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("x", encoding="utf-8")
            init_run(root / ".atd", "P1", "RUN-1", [doc])
            with self.assertRaises(FileExistsError):
                init_run(root / ".atd", "P1", "RUN-1", [doc])

    def test_rejects_absolute_project_id(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("x", encoding="utf-8")
            with self.assertRaises(ValueError):
                init_run(root / ".atd", "/tmp/escape", "RUN-1", [doc])

    def test_rejects_parent_traversal_run_id(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("x", encoding="utf-8")
            with self.assertRaises(ValueError):
                init_run(root / ".atd", "P1", "../escape", [doc])

    def test_change_dag_uses_change_phases(self):
        import json

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = root / "prd.md"
            doc.write_text("x", encoding="utf-8")
            run_dir = init_run(
                root / ".atd", "P1", "RUN-CHG", [doc], dag="change"
            )
            run = json.loads((run_dir / "run.json").read_text(encoding="utf-8"))
            self.assertEqual(run["dag"], "change")
            self.assertIn("C1", run["phases"])
            self.assertIn("C5B", run["phases"])
            self.assertNotIn("A1", run["phases"])


if __name__ == "__main__":
    unittest.main()
