import json
import tempfile
import unittest
from pathlib import Path

from tools.atd.baseline import (
    compare_baseline_cases,
    compare_baselines,
    publish_baseline,
)


class BaselineTest(unittest.TestCase):
    def test_publish_creates_immutable_copy_and_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "artifacts" / "a.json").write_text(
                json.dumps({"artifact_type": "test_case_ir", "status": "draft"}),
                encoding="utf-8",
            )
            baseline = publish_baseline(run, root / "baseline")
            self.assertTrue((baseline / "artifacts" / "a.json").exists())
            published = json.loads(
                (baseline / "artifacts" / "a.json").read_text(encoding="utf-8")
            )
            self.assertEqual(published["status"], "published")
            manifest = json.loads(
                (baseline / "manifest.json").read_text(encoding="utf-8")
            )
            self.assertEqual(len(manifest["files"]), 1)
            self.assertIn("sha256", manifest["files"][0])

    def test_publish_requires_passing_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "gates").mkdir()
            (run / "gates" / "C-G4.json").write_text(
                json.dumps({"status": "fail"}), encoding="utf-8"
            )
            with self.assertRaises(ValueError):
                publish_baseline(run, root / "baseline", required_gate="C-G4")

    def test_publish_marks_artifacts_published_with_passing_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "gates").mkdir()
            (run / "gates" / "C-G4.json").write_text(
                json.dumps({"status": "pass"}), encoding="utf-8"
            )
            (run / "artifacts" / "a.json").write_text(
                json.dumps({"artifact_type": "test_case_ir", "status": "draft"}),
                encoding="utf-8",
            )
            baseline = publish_baseline(
                run, root / "baseline", required_gate="C-G4"
            )
            published = json.loads(
                (baseline / "artifacts" / "a.json").read_text(encoding="utf-8")
            )
            self.assertEqual(published["status"], "published")

    def test_publish_refuses_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = root / "run"
            (run / "artifacts").mkdir(parents=True)
            publish_baseline(run, root / "baseline")
            with self.assertRaises(FileExistsError):
                publish_baseline(run, root / "baseline")

    def test_compare_baselines(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            old = root / "old"
            new = root / "new"
            for target in (old, new):
                (target / "artifacts").mkdir(parents=True)
            (old / "artifacts" / "same.json").write_text("same", encoding="utf-8")
            (new / "artifacts" / "same.json").write_text("same", encoding="utf-8")
            (old / "artifacts" / "modified.json").write_text("old", encoding="utf-8")
            (new / "artifacts" / "modified.json").write_text("new", encoding="utf-8")
            (old / "artifacts" / "removed.json").write_text("gone", encoding="utf-8")
            (new / "artifacts" / "added.json").write_text("new", encoding="utf-8")

            result = compare_baselines(old, new)
            self.assertEqual(result["unchanged"], ["artifacts/same.json"])
            self.assertEqual(result["modified"], ["artifacts/modified.json"])
            self.assertEqual(result["removed"], ["artifacts/removed.json"])
            self.assertEqual(result["added"], ["artifacts/added.json"])

    def test_compare_baseline_cases_per_case(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            old = root / "old"
            new = root / "new"
            for target, cases in (
                (
                    old,
                    [
                        {"case_id": "TC-1", "title": "same"},
                        {"case_id": "TC-2", "title": "old"},
                        {"case_id": "TC-3", "title": "removed"},
                    ],
                ),
                (
                    new,
                    [
                        {"case_id": "TC-1", "title": "same"},
                        {"case_id": "TC-2", "title": "new"},
                        {"case_id": "TC-4", "title": "added"},
                    ],
                ),
            ):
                (target / "artifacts").mkdir(parents=True)
                (target / "artifacts" / "test-case-ir.json").write_text(
                    json.dumps({"test_cases": cases}), encoding="utf-8"
                )
            result = compare_baseline_cases(old, new)
            self.assertEqual(result["unchanged"], ["TC-1"])
            self.assertEqual(result["modified"], ["TC-2"])
            self.assertEqual(result["removed"], ["TC-3"])
            self.assertEqual(result["added"], ["TC-4"])


if __name__ == "__main__":
    unittest.main()
