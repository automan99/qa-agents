import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

from tools.atd.lifecycle import verify_content_hash
from tools.atd.tests.test_full_pipeline import full_artifacts

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"
CORPUS = ROOT / "evaluation" / "golden-dataset" / "corpus.yaml"
THRESHOLDS = ROOT / "evaluation" / "thresholds.json"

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


def run_cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(CLI), *args],
        capture_output=True,
        text=True,
        cwd=ROOT,
    )


class GoldenDatasetTest(unittest.TestCase):
    def test_corpus_contains_20_to_30_documents(self):
        corpus = yaml.safe_load(CORPUS.read_text(encoding="utf-8"))
        samples = corpus["samples"]
        documents = 0
        ids = set()
        for entry in samples:
            self.assertNotIn(entry["id"], ids)
            ids.add(entry["id"])
            if entry["kind"] == "design":
                documents += 1
                self.assertTrue(
                    (CORPUS.parent / entry["path"]).is_file(), entry["id"]
                )
            else:
                documents += 2
                self.assertTrue(
                    (CORPUS.parent / entry["old_path"]).is_file(), entry["id"]
                )
                self.assertTrue(
                    (CORPUS.parent / entry["new_path"]).is_file(), entry["id"]
                )
        self.assertGreaterEqual(documents, 20)
        self.assertLessEqual(documents, 30)
        # Bound the corpus size explicitly as well, so it cannot silently
        # shrink or grow outside the supported 20-30 document range.
        self.assertGreaterEqual(len(samples), 20)
        self.assertLessEqual(len(samples), 30)
        # Every entry must be a known kind; keep the count self-consistent.
        design_count = sum(
            1 for entry in samples if entry.get("kind") == "design"
        )
        change_count = sum(
            1 for entry in samples if entry.get("kind") == "change"
        )
        self.assertEqual(len(samples), design_count + change_count)

    def test_golden_runner_passes(self):
        result = subprocess.run(
            [sys.executable, str(ROOT / "evaluation" / "run_golden.py")],
            capture_output=True,
            text=True,
            cwd=ROOT,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["status"], "pass", report["errors"])
        # Derive the expected counts from the corpus instead of hard-coding
        # them, so adding a corpus entry does not make this test stale.
        corpus = yaml.safe_load(CORPUS.read_text(encoding="utf-8"))
        entries = [
            entry
            for entry in corpus["samples"]
            if entry.get("kind") in ("design", "change")
        ]
        design_samples = sum(
            1 for entry in entries if entry["kind"] == "design"
        )
        change_samples = sum(
            1 for entry in entries if entry["kind"] == "change"
        )
        self.assertEqual(report["samples"], len(entries))
        self.assertEqual(
            report["documents"], design_samples + 2 * change_samples
        )
        self.assertEqual(report["design_samples"], design_samples)
        self.assertEqual(report["change_samples"], change_samples)

    def test_corpus_expectations_are_present_for_every_sample(self):
        corpus = yaml.safe_load(CORPUS.read_text(encoding="utf-8"))
        for entry in corpus["samples"]:
            expectations = entry.get("expectations")
            self.assertIsInstance(expectations, dict, entry["id"])
            self.assertTrue(expectations, entry["id"])
            if entry["kind"] == "design":
                self.assertIn("required_terms", expectations, entry["id"])
                self.assertIn("required_numbers", expectations, entry["id"])
            else:
                self.assertIn("new_terms", expectations, entry["id"])

    def test_golden_runner_enforces_expectations(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "requirement.md").write_text(
                "# Sample\nonly content", encoding="utf-8"
            )
            corpus = root / "corpus.yaml"
            corpus.write_text(
                "version: '1.0'\n"
                "samples:\n"
                "  - id: EXP-1\n"
                "    kind: design\n"
                "    domain: sample\n"
                "    path: requirement.md\n"
                "    description: expectation check\n"
                "    expectations:\n"
                "      required_terms: [absent_term]\n"
                "      required_numbers: []\n",
                encoding="utf-8",
            )
            result = subprocess.run(
                [
                    sys.executable,
                    str(ROOT / "evaluation" / "run_golden.py"),
                    "--corpus",
                    str(corpus),
                ],
                capture_output=True,
                text=True,
                cwd=ROOT,
            )
            self.assertNotEqual(result.returncode, 0)
            report = json.loads(result.stdout)
            self.assertTrue(
                any("absent_term" in error for error in report["errors"]),
                report["errors"],
            )

    def test_reference_run_passes_golden_eval(self):
        result = subprocess.run(
            [
                sys.executable,
                str(ROOT / "evaluation" / "run_golden_eval.py"),
                "--corpus",
                str(CORPUS),
                "--runs-root",
                str(ROOT / "evaluation" / "golden-dataset" / "reference"),
                "--sample",
                "ORD-001",
            ],
            capture_output=True,
            text=True,
            cwd=ROOT,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["status"], "pass", report["errors"])
        self.assertEqual(report["evaluated"], 1)
        self.assertEqual(report["details"]["ORD-001"]["gates"]["G4"], "pass")

    def test_change_reference_passes_golden_eval(self):
        result = subprocess.run(
            [
                sys.executable,
                str(ROOT / "evaluation" / "run_golden_eval.py"),
                "--corpus",
                str(CORPUS),
                "--runs-root",
                str(ROOT / "evaluation" / "golden-dataset" / "reference"),
                "--sample",
                "ORD-002",
            ],
            capture_output=True,
            text=True,
            cwd=ROOT,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["status"], "pass", report["errors"])
        self.assertEqual(report["evaluated"], 1)
        self.assertEqual(
            report["details"]["ORD-002"]["gates"]["C-G1"], "pass"
        )
        self.assertEqual(
            report["details"]["ORD-002"]["gates"]["C-G4"], "pass"
        )

    def test_cli_end_to_end_on_golden_sample(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            doc = (
                ROOT
                / "evaluation"
                / "golden-dataset"
                / "requirements"
                / "ORD-001.md"
            )

            result = run_cli(
                "init-run",
                "--root",
                str(root / ".atd"),
                "--project",
                "GOLD",
                "--run-id",
                "RUN-E2E",
                "--doc",
                str(doc),
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            run_dir = Path(result.stdout.strip())

            # 该端到端用例使用 schema 1.0 的历史夹具；显式标记为 legacy，
            # 验证旧运行在新默认 obligation-v1 之外仍能通过原有门禁。
            run_path = run_dir / "run.json"
            run = json.loads(run_path.read_text(encoding="utf-8"))
            run["coverage_profile"] = "legacy"
            run_path.write_text(
                json.dumps(run, ensure_ascii=False), encoding="utf-8"
            )

            result = run_cli(
                "parse-docs",
                "--run-dir",
                str(run_dir),
                "--doc",
                str(doc),
                "--document-id",
                "ORD-001",
                "--version",
                "v1",
            )
            self.assertEqual(result.returncode, 0, result.stderr)

            for artifact_type, filename in FILES.items():
                (run_dir / "artifacts" / filename).write_text(
                    json.dumps(
                        full_artifacts()[artifact_type], ensure_ascii=False
                    ),
                    encoding="utf-8",
                )

            result = run_cli("validate", "--run-dir", str(run_dir))
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

            result = run_cli("build-traceability", "--run-dir", str(run_dir))
            self.assertEqual(result.returncode, 0, result.stderr)

            for gate in ("G1", "G2", "G3", "G4", "G5"):
                result = run_cli(
                    "check-gate", "--gate", gate, "--run-dir", str(run_dir)
                )
                self.assertEqual(
                    result.returncode, 0, f"{gate}: {result.stdout}"
                )

            result = run_cli("render-doc", "--run-dir", str(run_dir))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(
                (run_dir / "final" / "acceptance-test-design.md").is_file()
            )

            result = run_cli(
                "eval",
                "--run-dir",
                str(run_dir),
                "--thresholds",
                str(THRESHOLDS),
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

            case_ir = run_dir / "artifacts" / "test-case-ir.json"
            for target in ("validating", "review_pending"):
                result = run_cli(
                    "transition-artifact",
                    "--run-dir",
                    str(run_dir),
                    "--artifact",
                    str(case_ir),
                    "--to",
                    target,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
            result = run_cli(
                "transition-artifact",
                "--run-dir",
                str(run_dir),
                "--artifact",
                str(case_ir),
                "--to",
                "approved",
                "--quality-status",
                "passed",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            result = run_cli(
                "transition-artifact",
                "--run-dir",
                str(run_dir),
                "--artifact",
                str(case_ir),
                "--to",
                "published",
            )
            self.assertEqual(result.returncode, 0, result.stderr)

            result = run_cli("verify-lifecycle", "--run-dir", str(run_dir))
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

            baseline = root / "baseline"
            result = run_cli(
                "publish-baseline",
                "--run-dir",
                str(run_dir),
                "--baseline-dir",
                str(baseline),
            )
            self.assertEqual(result.returncode, 0, result.stderr)

            result = run_cli(
                "verify-lifecycle",
                "--run-dir",
                str(run_dir),
                "--baseline-dir",
                str(baseline),
            )
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

            published = json.loads(
                (baseline / "artifacts" / "test-case-ir.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(published["status"], "published")
            self.assertEqual(verify_content_hash(published), [])


if __name__ == "__main__":
    unittest.main()
