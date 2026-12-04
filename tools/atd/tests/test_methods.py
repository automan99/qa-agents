import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.methods import (
    build_method_selection,
    load_catalog,
    select_methods,
)
from tools.atd.validate import validate_artifact

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"
CATALOG = ROOT / "methods" / "catalog.json"
SCHEMAS = ROOT / "schemas"


class MethodCatalogTest(unittest.TestCase):
    def test_catalog_is_complete_and_unique(self):
        catalog = load_catalog(CATALOG)
        methods = catalog["methods"]
        self.assertGreaterEqual(len(methods), 40)
        ids = [method["id"] for method in methods]
        self.assertEqual(len(ids), len(set(ids)))
        for method in methods:
            for field in ("id", "name", "group", "guidance", "signals", "status"):
                self.assertIn(field, method)


class MethodSelectionTest(unittest.TestCase):
    def setUp(self):
        self.catalog = load_catalog(CATALOG)

    def selected(self, requirements, has_history=False):
        return {
            item["id"]: item
            for item in select_methods(requirements, self.catalog, has_history)["methods"]
        }

    def test_boundary_and_exception_requirement(self):
        methods = self.selected(
            [
                {
                    "id": "REQ-1",
                    "priority": "P0",
                    "boundaries": [{"min": 200}],
                    "exceptions": ["invalid amount"],
                    "title": "Minimum amount",
                    "description": "amount below 200 is rejected",
                }
            ]
        )
        self.assertIn("boundary-value", methods)
        self.assertIn("out-of-range", methods)
        self.assertIn("null", methods)

    def test_performance_without_threshold_requires_info(self):
        methods = self.selected(
            [
                {
                    "id": "REQ-1",
                    "priority": "P1",
                    "title": "Order search",
                    "description": "响应时间要快",
                }
            ]
        )
        self.assertIn("performance", methods)
        self.assertIn("performance_threshold", methods["performance"]["requires_info"])

    def test_performance_with_threshold_has_no_missing_info(self):
        methods = self.selected(
            [
                {
                    "id": "REQ-1",
                    "priority": "P1",
                    "title": "Order search",
                    "description": "响应时间不超过 200ms",
                }
            ]
        )
        self.assertEqual(methods["performance"]["requires_info"], [])

    def test_three_inputs_select_pairwise(self):
        methods = self.selected(
            [
                {
                    "id": "REQ-1",
                    "priority": "P1",
                    "inputs": ["a", "b", "c"],
                    "title": "Combination",
                    "description": "multiple parameters",
                }
            ]
        )
        self.assertIn("pairwise", methods)

    def test_states_select_state_transition(self):
        methods = self.selected(
            [
                {
                    "id": "REQ-1",
                    "priority": "P1",
                    "states": ["created", "paid", "cancelled"],
                    "title": "Order state",
                    "description": "state changes",
                }
            ]
        )
        self.assertIn("state-transition", methods)

    def test_history_selects_defect_pattern(self):
        methods = self.selected(
            [{"id": "REQ-1", "priority": "P1", "title": "Amount"}],
            has_history=True,
        )
        self.assertIn("historical-defect-pattern", methods)

    def test_cli_writes_schema_valid_selection(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "run.json").write_text(
                json.dumps({"run_id": "R1", "project_id": "P1", "task_id": "R1"}),
                encoding="utf-8",
            )
            (run / "artifacts" / "requirement-ir.json").write_text(
                json.dumps(
                    {
                        "artifact_type": "requirement_ir",
                        "requirements": [
                            {
                                "id": "REQ-1",
                                "priority": "P0",
                                "boundaries": [{"min": 200}],
                                "title": "Minimum amount",
                                "description": "amount",
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            out = run / "artifacts" / "method-selection.json"
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "select-methods",
                    "--run-dir",
                    str(run),
                    "--out",
                    str(out),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(data["artifact_type"], "method_selection")
            errors = validate_artifact(
                data, SCHEMAS / "method-selection.schema.json", SCHEMAS
            )
            self.assertEqual(errors, [])


if __name__ == "__main__":
    unittest.main()
