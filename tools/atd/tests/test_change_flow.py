import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

from tools.atd.gate import check_gate
from tools.atd.scheduler import load_dag
from tools.atd.workflow_gen import generate_dsh_workflow

ROOT = Path(__file__).resolve().parents[3]
CHANGE_DAG = ROOT / "orchestration" / "dag" / "change.yaml"


class ChangeFlowTest(unittest.TestCase):
    def test_change_dag_has_expected_stages(self):
        dag = load_dag(CHANGE_DAG)
        ids = [node["id"] for node in dag["nodes"]]
        self.assertEqual(ids[0], "C1")
        for stage in ("C1", "C2", "C3", "C4", "C5", "C6"):
            self.assertIn(stage, ids)
        self.assertEqual(dag["repair_loop"]["max_rounds"], 2)

    def test_change_workflow_is_candidate(self):
        workflow = generate_dsh_workflow(load_dag(CHANGE_DAG))
        self.assertEqual(workflow["workflow_id"], "change")
        self.assertEqual(workflow["status"], "candidate_unverified")
        types = {node["type"] for node in workflow["nodes"]}
        self.assertTrue({"task", "parallel", "loop", "human_approval"}.issubset(types))

    def test_change_playbook_exists(self):
        text = (ROOT / "packaging/claude-code/commands/change.md").read_text(
            encoding="utf-8"
        )
        for stage in ("C1", "C2", "C3", "C4", "C5", "C6"):
            self.assertIn(stage, text)
        self.assertIn("impact", text.lower())
        self.assertIn("baseline", text.lower())

    def test_build_emits_change_workflow(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "build.py"),
                    "--target",
                    "dsh",
                    "--out",
                    str(out),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            path = out / "dsh" / "workflows" / "change.candidate.yaml"
            self.assertTrue(path.exists())
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
            self.assertEqual(data["status"], "candidate_unverified")


class RegressionGateTest(unittest.TestCase):
    def test_c_g4_fails_on_review_verdict(self):
        result = check_gate(
            "C-G4",
            {
                "unaffected_verification": {"verification_status": "pass"},
                "regression_report": {
                    "verdict": "review",
                    "review_status": "COMPLETE",
                    "unaffected_assets_verified": False,
                    "regressions": [],
                },
            },
        )
        self.assertEqual(result["status"], "fail")

    def test_c_g4_passes_on_clean_report(self):
        result = check_gate(
            "C-G4",
            {
                "unaffected_verification": {"verification_status": "pass"},
                "regression_report": {
                    "verdict": "pass",
                    "review_status": "COMPLETE",
                    "unaffected_assets_verified": True,
                    "regressions": [],
                },
            },
        )
        self.assertEqual(result["status"], "pass")

    def test_c_g4_blocks_missing_verification(self):
        result = check_gate(
            "C-G4",
            {
                "regression_report": {
                    "verdict": "pass",
                    "review_status": "COMPLETE",
                    "unaffected_assets_verified": True,
                    "regressions": [],
                }
            },
        )
        self.assertEqual(result["status"], "fail")


class ChangeG1Test(unittest.TestCase):
    def test_c_g1_blocks_unresolved_conflict(self):
        result = check_gate(
            "C-G1",
            {
                "change_ir": {
                    "changes": [
                        {
                            "change_id": "CHG-1",
                            "change_type": "CONFLICT",
                            "requires_confirmation": True,
                        }
                    ]
                }
            },
        )
        self.assertEqual(result["status"], "fail")

    def test_c_g1_passes_clean_change(self):
        result = check_gate(
            "C-G1",
            {
                "change_ir": {
                    "changes": [
                        {
                            "change_id": "CHG-1",
                            "change_type": "MODIFY",
                            "requires_confirmation": False,
                        }
                    ]
                }
            },
        )
        self.assertEqual(result["status"], "pass")


if __name__ == "__main__":
    unittest.main()
