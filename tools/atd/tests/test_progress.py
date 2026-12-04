import json
import tempfile
import unittest
from pathlib import Path

from tools.atd.audit import read_events
from tools.atd.progress import load_module_progress, update_module


class ModuleProgressTest(unittest.TestCase):
    def test_update_module_records_lifecycle(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            (run_dir / "artifacts").mkdir(parents=True)
            update_module(run_dir, "A6", "order", "running")
            update_module(run_dir, "A6", "order", "passed")
            data = load_module_progress(run_dir)
            order = data["modules"]["order"]
            self.assertEqual(order["status"], "passed")
            self.assertIn("started_at", order)
            self.assertIn("finished_at", order)
            self.assertEqual(
                [e["event"] for e in read_events(run_dir)],
                ["module_started", "module_finished"],
            )

    def test_missing_progress_file_returns_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(load_module_progress(Path(tmp)), {"modules": {}})
