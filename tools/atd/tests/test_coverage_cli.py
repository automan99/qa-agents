"""覆盖义务 CLI、DAG 节点与文档渲染测试。"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"


class CoverageCliTest(unittest.TestCase):
    def test_dag_has_coverage_nodes(self):
        import yaml

        dag = yaml.safe_load(
            (ROOT / "orchestration/dag/first-design.yaml").read_text(
                encoding="utf-8"
            )
        )
        ids = {node["id"] for node in dag["nodes"]}
        self.assertIn("A4.5", ids)
        self.assertIn("A5.5", ids)

    def test_render_contains_coverage_report(self):
        from tools.atd.render import render_document

        document = render_document({
            "coverage_obligation_ir": {
                "obligations": [],
                "summary": {
                    "total": 1,
                    "covered": 1,
                    "pending": 0,
                    "not_applicable": 0,
                    "waived": 0,
                    "uncovered": 0,
                },
                "gaps": [],
            },
        })
        self.assertIn("覆盖义务", document)

    def test_derive_obligations_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            run = Path(tmp) / "run"
            (run / "artifacts").mkdir(parents=True)
            (run / "gates").mkdir()
            (run / "run.json").write_text(
                json.dumps({
                    "run_id": "R1",
                    "project_id": "P1",
                    "phases": {},
                    "artifacts": [],
                    "gates": {},
                }),
                encoding="utf-8",
            )
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "derive-obligations",
                    "--run-dir",
                    str(run),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(
                (run / "artifacts/coverage-obligation-ir.json").exists()
            )


if __name__ == "__main__":
    unittest.main()
