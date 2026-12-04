import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

from tools.atd.scheduler import load_dag
from tools.atd.workflow_gen import generate_dsh_workflow

ROOT = Path(__file__).resolve().parents[3]
DAG = ROOT / "orchestration" / "dag" / "first-design.yaml"
CHANGE_DAG = ROOT / "orchestration" / "dag" / "change.yaml"


class WorkflowGenTest(unittest.TestCase):
    def test_workflow_is_marked_candidate(self):
        workflow = generate_dsh_workflow(load_dag(DAG))
        self.assertEqual(workflow["status"], "candidate_unverified")
        self.assertEqual(workflow["workflow_id"], "first-design")

    def test_workflow_contains_required_node_types(self):
        workflow = generate_dsh_workflow(load_dag(DAG))
        types = {node["type"] for node in workflow["nodes"]}
        self.assertTrue({"task", "parallel", "loop", "human_approval"}.issubset(types))

    def test_review_depends_on_merge_and_human_approval_on_leaf(self):
        workflow = generate_dsh_workflow(load_dag(DAG))
        nodes = {node["id"]: node for node in workflow["nodes"]}
        self.assertIn("MERGE-CASES", nodes["A8"]["depends_on"])
        self.assertIn("A9", nodes["HUMAN-APPROVAL"]["depends_on"])

    def test_all_dependencies_resolve(self):
        for dag_path in (DAG, CHANGE_DAG):
            with self.subTest(dag=dag_path.name):
                workflow = generate_dsh_workflow(load_dag(dag_path))
                ids = {node["id"] for node in workflow["nodes"]}
                for node in workflow["nodes"]:
                    for dependency in node.get("depends_on", []) or []:
                        self.assertIn(dependency, ids, (node["id"], dependency))

    def test_playbook_mentions_all_phases_and_gates(self):
        text = (ROOT / "packaging/claude-code/commands/design.md").read_text(
            encoding="utf-8"
        )
        for phase in ("A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9"):
            self.assertIn(phase, text)
        for gate in ("G1", "G2", "G3", "G4", "G5"):
            self.assertIn(gate, text)

    def test_build_emits_candidate_workflow(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dist"
            subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "build.py"),
                    "--target",
                    "all",
                    "--out",
                    str(out),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            path = out / "dsh" / "workflows" / "first-design.candidate.yaml"
            self.assertTrue(path.exists())
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
            self.assertEqual(data["status"], "candidate_unverified")


if __name__ == "__main__":
    unittest.main()
