import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.change_plan import build_change_plan

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


class ChangePlanTest(unittest.TestCase):
    def test_groups_cases_and_points_by_module(self):
        impact = {
            "affected_assets": [
                {"asset_id": "TC-1", "impact_level": "HIGH"},
                {"asset_id": "TC-2", "impact_level": "MEDIUM"},
                {"asset_id": "TP-1", "impact_level": "HIGH"},
            ]
        }
        artifacts = {
            "test_case_ir": {
                "test_cases": [
                    {"case_id": "TC-1", "module": "order"},
                    {"case_id": "TC-2", "module": "payment"},
                ]
            },
            "test_point_ir": {
                "test_points": [{"id": "TP-1", "module": "order"}]
            },
        }
        plan = build_change_plan(impact, artifacts)
        self.assertEqual(plan["modules"]["order"]["case_ids"], ["TC-1"])
        self.assertEqual(plan["modules"]["order"]["test_point_ids"], ["TP-1"])
        self.assertEqual(plan["modules"]["order"]["max_impact_level"], "HIGH")
        self.assertEqual(plan["modules"]["payment"]["case_ids"], ["TC-2"])

    def test_cli_writes_change_plan(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "artifacts" / "impact-ir.json").write_text(
                json.dumps(
                    {
                        "affected_assets": [
                            {"asset_id": "TC-1", "impact_level": "HIGH"}
                        ]
                    }
                ),
                encoding="utf-8",
            )
            (run / "artifacts" / "test-case-ir.json").write_text(
                json.dumps(
                    {
                        "artifact_type": "test_case_ir",
                        "test_cases": [{"case_id": "TC-1", "module": "order"}],
                    }
                ),
                encoding="utf-8",
            )
            out = run / "artifacts" / "change-plan.json"
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "change-plan",
                    "--run-dir",
                    str(run),
                    "--impact",
                    str(run / "artifacts" / "impact-ir.json"),
                    "--out",
                    str(out),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            plan = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(plan["modules"]["order"]["case_ids"], ["TC-1"])


if __name__ == "__main__":
    unittest.main()
