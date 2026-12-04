import json
import tempfile
import unittest
from pathlib import Path

from tools.atd.evaluate import evaluate_run
from tools.atd.experience import load_experience, select_experience
from tools.atd.tests.test_eval import FILES, full_artifacts

ROOT = Path(__file__).resolve().parents[3]


def write_artifacts(run_dir: Path, artifacts: dict) -> None:
    (run_dir / "artifacts").mkdir(parents=True)
    (run_dir / "final").mkdir()
    for artifact_type, data in artifacts.items():
        (run_dir / "artifacts" / FILES[artifact_type]).write_text(
            json.dumps(data, ensure_ascii=False), encoding="utf-8"
        )


class M3ConformanceTest(unittest.TestCase):
    def test_metrics_and_eval_pass_complete_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_artifacts(run_dir, full_artifacts())
            result = evaluate_run(
                run_dir,
                {
                    "required_artifacts": [
                        "requirement_ir",
                        "test_point_ir",
                        "test_case_ir",
                    ],
                    "requirement_coverage_min": 1.0,
                    "test_point_coverage_min": 1.0,
                    "duplicate_rate_max": 0.0,
                    "traceability_completeness_min": 1.0,
                },
            )
            self.assertEqual(result["status"], "pass", result["failures"])
            self.assertEqual(result["metrics"]["requirement_coverage"], 1.0)

    def test_duplicate_cases_fail_duplicate_threshold(self):
        with tempfile.TemporaryDirectory() as tmp:
            artifacts = full_artifacts()
            duplicate = dict(artifacts["test_case_ir"]["test_cases"][0])
            artifacts["test_case_ir"]["test_cases"].append(duplicate)
            run_dir = Path(tmp) / "run"
            write_artifacts(run_dir, artifacts)
            result = evaluate_run(run_dir, {"duplicate_rate_max": 0.0})
            self.assertEqual(result["status"], "fail")
            self.assertGreater(result["metrics"]["duplicate_rate"], 0.0)

    def test_experience_selection_from_repo_assets(self):
        experiences = load_experience(ROOT / "experience")
        selected = select_experience(
            [
                {
                    "id": "REQ-X",
                    "title": "Minimum order amount",
                    "description": "amount boundary",
                }
            ],
            experiences,
        )
        self.assertIn("EXP-AMOUNT-001", {item["id"] for item in selected})
        for item in selected:
            self.assertNotIn("test_cases", item)
            self.assertIn(
                item["reuse_policy"],
                {"pattern_only", "heuristic_only", "reference_only"},
            )

    def test_golden_fixtures_exist(self):
        self.assertTrue((ROOT / "conformance/fixtures/FX-001/prd.md").exists())
        self.assertTrue((ROOT / "conformance/fixtures/FX-002/prd.md").exists())


if __name__ == "__main__":
    unittest.main()
