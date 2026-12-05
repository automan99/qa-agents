import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.evaluate import evaluate_run
from tools.atd.tests.test_full_pipeline import full_artifacts

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"
MANIFEST = ROOT / "evaluation" / "golden-dataset" / "manifest.yaml"

FILES = {
    "requirement_ir": "requirement-ir.json",
    "business_rule_ir": "business-rule-ir.json",
    "requirement_quality_report": "requirement-quality-report.json",
    "conflict_ir": "conflict-ir.json",
    "experience_context": "experience-context.json",
    "strategy_ir": "strategy-ir.json",
    "test_model_ir": "test-model-ir.json",
    "test_point_ir": "test-point-ir.json",
    "test_case_ir": "test-case-ir.json",
    "risk_ir": "risk-ir.json",
    "review_report": "review-report.json",
}


def write_run(run_dir: Path) -> None:
    (run_dir / "artifacts").mkdir(parents=True)
    (run_dir / "final").mkdir()
    for artifact_type, data in full_artifacts().items():
        (run_dir / "artifacts" / FILES[artifact_type]).write_text(
            json.dumps(data, ensure_ascii=False), encoding="utf-8"
        )


class EvalTest(unittest.TestCase):
    def test_v2_run_without_ledger_fails_eval(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            (run_dir / "run.json").write_text(
                json.dumps({"coverage_profile": "obligation-v1"}),
                encoding="utf-8",
            )
            result = evaluate_run(
                run_dir,
                {
                    "obligation_disposition_completeness_min": 1.0,
                    "obligation_evidence_coverage_min": 0.9,
                    "critical_obligation_evidence_coverage_min": 1.0,
                    "risk_closure_min": 1.0,
                },
            )
            self.assertEqual(result["status"], "fail")
            self.assertTrue(any(
                "coverage_obligation_ir" in failure
                for failure in result["failures"]
            ))
            self.assertEqual(
                result["metrics"]["obligation_evidence_coverage"], 0.0
            )

    def test_eval_passes_complete_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            result = evaluate_run(
                run_dir,
                {
                    "required_artifacts": ["requirement_ir", "test_case_ir"],
                    "requirement_coverage_min": 1.0,
                    "duplicate_rate_max": 0.0,
                },
            )
            self.assertEqual(result["status"], "pass", result["failures"])
            self.assertEqual(result["metrics"]["requirement_coverage"], 1.0)

    def test_eval_fails_threshold(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            result = evaluate_run(
                run_dir, {"requirement_coverage_min": 1.5}
            )
            self.assertEqual(result["status"], "fail")
            self.assertTrue(any("requirement_coverage" in f for f in result["failures"]))

    def test_eval_fails_missing_artifact(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            (run_dir / "artifacts").mkdir(parents=True)
            result = evaluate_run(
                run_dir, {"required_artifacts": ["requirement_ir"]}
            )
            self.assertEqual(result["status"], "fail")
            self.assertTrue(any("requirement_ir" in f for f in result["failures"]))

    def test_cli_eval_writes_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run_dir = root / "run"
            write_run(run_dir)
            thresholds = root / "thresholds.json"
            thresholds.write_text(
                json.dumps(
                    {
                        "required_artifacts": ["requirement_ir"],
                        "requirement_coverage_min": 1.0,
                    }
                ),
                encoding="utf-8",
            )
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "eval",
                    "--run-dir",
                    str(run_dir),
                    "--thresholds",
                    str(thresholds),
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            report = json.loads(
                (run_dir / "final" / "eval-report.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(report["status"], "pass")

    def test_golden_manifest_exists(self):
        self.assertTrue(MANIFEST.exists())


if __name__ == "__main__":
    unittest.main()
