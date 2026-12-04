import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools.atd.documents import build_document_ir
from tools.atd.lifecycle import (
    compute_content_hash,
    seal_artifact,
    transition_artifact,
    transition_artifact_in_run,
    verify_content_hash,
    verify_lifecycle,
)

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"
HASH = "sha256:" + "0" * 64


def envelope(artifact_id: str = "CF-IR-1") -> dict:
    return {
        "artifact_id": artifact_id,
        "artifact_type": "conflict_ir",
        "schema_version": "1.0",
        "project_id": "P1",
        "task_id": "T1",
        "source_refs": [{"document": "PRD-1@v1"}],
        "created_by": "test",
        "created_at": "2026-12-04T10:00:00Z",
        "version": 1,
        "content_hash": HASH,
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
        "conflicts": [],
    }


def write_run(run_dir: Path, dag: str = "first-design") -> None:
    (run_dir / "artifacts").mkdir(parents=True)
    (run_dir / "gates").mkdir()
    (run_dir / "run.json").write_text(
        json.dumps(
            {
                "run_id": "R1",
                "project_id": "P1",
                "task_id": "R1",
                "dag": dag,
                "artifacts": [],
                "gates": {},
            }
        ),
        encoding="utf-8",
    )


class LifecycleUnitTest(unittest.TestCase):
    def test_valid_transition_chain(self):
        artifact = envelope()
        artifact = transition_artifact(artifact, "validating")
        self.assertEqual(artifact["status"], "validating")
        self.assertNotEqual(artifact["content_hash"], HASH)
        artifact = transition_artifact(artifact, "review_pending")
        artifact = transition_artifact(
            artifact, "approved", quality_status="passed"
        )
        artifact = transition_artifact(artifact, "published")
        self.assertEqual(artifact["status"], "published")

    def test_illegal_transition_is_rejected(self):
        with self.assertRaises(ValueError):
            transition_artifact(envelope(), "approved")

    def test_sealing_detects_payload_tampering(self):
        artifact = transition_artifact(envelope(), "validating")
        self.assertEqual(verify_content_hash(artifact), [])
        artifact["conflicts"].append({"id": "CF-1"})
        self.assertTrue(verify_content_hash(artifact))

    def test_approval_requires_passing_quality(self):
        artifact = transition_artifact(envelope(), "validating")
        artifact = transition_artifact(artifact, "review_pending")
        with self.assertRaises(ValueError):
            transition_artifact(artifact, "approved")
        approved = transition_artifact(
            artifact, "approved", quality_status="passed"
        )
        self.assertEqual(approved["quality_status"], "passed")

    def test_published_artifact_is_immutable(self):
        artifact = transition_artifact(envelope(), "validating")
        artifact = transition_artifact(artifact, "review_pending")
        artifact = transition_artifact(
            artifact, "approved", quality_status="passed"
        )
        artifact = transition_artifact(artifact, "published")
        with self.assertRaises(ValueError):
            transition_artifact(artifact, "review_pending")

    def test_tool_built_artifacts_are_sealed(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "prd.md"
            path.write_text("# Order\nminimum 200", encoding="utf-8")
            ir = build_document_ir(path, "PRD-1", "v1")
            self.assertEqual(verify_content_hash(ir), [])
            self.assertEqual(ir["content_hash"], compute_content_hash(ir))


class LifecycleRunTest(unittest.TestCase):
    def _write_gate(self, run_dir: Path, gate: str, status: str = "pass") -> None:
        (run_dir / "gates" / f"{gate}.json").write_text(
            json.dumps({"status": status}), encoding="utf-8"
        )

    def _write_review_report(
        self,
        run_dir: Path,
        verdict: str = "pass",
        kind: str = "review",
        name: str = "review-report.json",
        target_artifacts: list[str] | None = None,
    ) -> None:
        if kind == "regression":
            data = {
                "artifact_id": "RR-1",
                "artifact_type": "regression_report",
                "status": "draft",
                "quality_status": "pending",
                "report_id": "RR-1",
                "verdict": verdict,
                "review_status": "COMPLETE",
                "unaffected_assets_verified": True,
                "regressions": [],
            }
            name = "regression-report.json"
        else:
            data = {
                "artifact_id": "REV-1",
                "artifact_type": "review_report",
                "status": "draft",
                "quality_status": "pending",
                "review_id": "REV-1",
                "target_artifacts": target_artifacts or [],
                "verdict": verdict,
                "review_status": "complete",
                "blockers": [],
            }
        (run_dir / "artifacts" / name).write_text(
            json.dumps(data), encoding="utf-8"
        )

    def test_approval_uses_review_report_targeting_the_artifact(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")
            transition_artifact_in_run(run_dir, artifact_path, "validating")
            transition_artifact_in_run(run_dir, artifact_path, "review_pending")
            self._write_gate(run_dir, "G4")

            self._write_review_report(
                run_dir,
                verdict="pass",
                name="targeted-pass.json",
                target_artifacts=["CF-IR-1"],
            )
            self._write_review_report(
                run_dir,
                verdict="fail",
                name="unrelated-fail.json",
                target_artifacts=["OTHER-IR"],
            )
            approved = transition_artifact_in_run(
                run_dir, artifact_path, "approved", quality_status="passed"
            )
            self.assertEqual(approved["status"], "approved")

    def test_approval_fails_when_targeted_review_report_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")
            transition_artifact_in_run(run_dir, artifact_path, "validating")
            transition_artifact_in_run(run_dir, artifact_path, "review_pending")
            self._write_gate(run_dir, "G4")

            self._write_review_report(
                run_dir,
                verdict="fail",
                name="targeted-fail.json",
                target_artifacts=["CF-IR-1"],
            )
            self._write_review_report(
                run_dir,
                verdict="pass",
                name="unrelated-pass.json",
                target_artifacts=["OTHER-IR"],
            )
            with self.assertRaises(ValueError):
                transition_artifact_in_run(
                    run_dir, artifact_path, "approved", quality_status="passed"
                )

    def test_approval_requires_passing_review_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")
            transition_artifact_in_run(run_dir, artifact_path, "validating")
            transition_artifact_in_run(run_dir, artifact_path, "review_pending")
            self._write_gate(run_dir, "G4")
            with self.assertRaises(ValueError) as caught:
                transition_artifact_in_run(
                    run_dir, artifact_path, "approved", quality_status="passed"
                )
            self.assertIn("评审报告", str(caught.exception))

            self._write_review_report(run_dir, verdict="fail")
            with self.assertRaises(ValueError):
                transition_artifact_in_run(
                    run_dir, artifact_path, "approved", quality_status="passed"
                )

            self._write_review_report(run_dir, verdict="pass")
            approved = transition_artifact_in_run(
                run_dir, artifact_path, "approved", quality_status="passed"
            )
            self.assertEqual(approved["status"], "approved")

    def test_approval_requires_review_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")
            transition_artifact_in_run(run_dir, artifact_path, "validating")
            transition_artifact_in_run(run_dir, artifact_path, "review_pending")
            with self.assertRaises(ValueError) as caught:
                transition_artifact_in_run(
                    run_dir, artifact_path, "approved", quality_status="passed"
                )
            self.assertIn("G4", str(caught.exception))

            self._write_gate(run_dir, "G4")
            self._write_review_report(run_dir)
            approved = transition_artifact_in_run(
                run_dir, artifact_path, "approved", quality_status="passed"
            )
            self.assertEqual(approved["status"], "approved")

    def test_change_approval_requires_c_g4_and_regression_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir, dag="change")
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")
            transition_artifact_in_run(run_dir, artifact_path, "validating")
            transition_artifact_in_run(run_dir, artifact_path, "review_pending")
            with self.assertRaises(ValueError) as caught:
                transition_artifact_in_run(
                    run_dir, artifact_path, "approved", quality_status="passed"
                )
            self.assertIn("C-G4", str(caught.exception))

            self._write_gate(run_dir, "C-G4")
            with self.assertRaises(ValueError) as caught:
                transition_artifact_in_run(
                    run_dir, artifact_path, "approved", quality_status="passed"
                )
            self.assertIn("回归报告", str(caught.exception))

            self._write_review_report(run_dir, kind="regression")
            approved = transition_artifact_in_run(
                run_dir, artifact_path, "approved", quality_status="passed"
            )
            self.assertEqual(approved["status"], "approved")

    def test_run_transition_requires_gate_before_publish(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")

            transition_artifact_in_run(run_dir, artifact_path, "validating")
            transition_artifact_in_run(run_dir, artifact_path, "review_pending")
            self._write_gate(run_dir, "G4")
            self._write_review_report(run_dir)
            transition_artifact_in_run(
                run_dir, artifact_path, "approved", quality_status="passed"
            )
            with self.assertRaises(ValueError):
                transition_artifact_in_run(run_dir, artifact_path, "published")

            self._write_gate(run_dir, "G5")
            published = transition_artifact_in_run(
                run_dir, artifact_path, "published"
            )
            self.assertEqual(published["status"], "published")
            self.assertEqual(verify_lifecycle(run_dir)["status"], "pass")

    def test_verify_lifecycle_detects_tampering_after_publish(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")
            transition_artifact_in_run(run_dir, artifact_path, "validating")
            transition_artifact_in_run(run_dir, artifact_path, "review_pending")
            self._write_gate(run_dir, "G4")
            self._write_review_report(run_dir)
            transition_artifact_in_run(
                run_dir, artifact_path, "approved", quality_status="passed"
            )
            self._write_gate(run_dir, "G5")
            transition_artifact_in_run(run_dir, artifact_path, "published")

            tampered = json.loads(artifact_path.read_text(encoding="utf-8"))
            tampered["conflicts"].append({"id": "CF-1"})
            seal_artifact(tampered)
            artifact_path.write_text(json.dumps(tampered), encoding="utf-8")

            result = verify_lifecycle(run_dir)
            self.assertEqual(result["status"], "fail")
            self.assertTrue(
                any("content_hash" in error for error in result["errors"])
            )

    def test_verify_lifecycle_detects_baseline_manifest_tampering(self):
        from tools.atd.baseline import publish_baseline

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run_dir = root / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")
            self._write_gate(run_dir, "G5")
            baseline = publish_baseline(
                run_dir, root / "baseline", required_gate="G5"
            )

            target = baseline / "artifacts" / "conflict-ir.json"
            target.write_text(
                target.read_text(encoding="utf-8") + " ", encoding="utf-8"
            )
            result = verify_lifecycle(run_dir, baseline_dir=baseline)
            self.assertEqual(result["status"], "fail")
            self.assertTrue(
                any("manifest" in error for error in result["errors"])
            )

    def test_verify_lifecycle_rejects_unlisted_baseline_file(self):
        from tools.atd.baseline import publish_baseline

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run_dir = root / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")
            self._write_gate(run_dir, "G5")
            baseline = publish_baseline(
                run_dir, root / "baseline", required_gate="G5"
            )
            (baseline / "artifacts" / "extra.json").write_text(
                "{}", encoding="utf-8"
            )
            result = verify_lifecycle(run_dir, baseline_dir=baseline)
            self.assertEqual(result["status"], "fail")
            self.assertTrue(
                any("未列出" in error for error in result["errors"])
            )

    def test_verify_lifecycle_accepts_sealed_baseline(self):
        from tools.atd.baseline import publish_baseline

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run_dir = root / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")
            self._write_gate(run_dir, "G5")
            baseline = publish_baseline(
                run_dir, root / "baseline", required_gate="G5"
            )
            published = json.loads(
                (baseline / "artifacts" / "conflict-ir.json").read_text(
                    encoding="utf-8"
                )
            )
            self.assertEqual(verify_content_hash(published), [])
            self.assertEqual(
                verify_lifecycle(run_dir, baseline_dir=baseline)["status"],
                "pass",
            )

    def test_transition_cli_and_verify_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")

            def cli(*args):
                return subprocess.run(
                    [sys.executable, str(CLI), *args],
                    capture_output=True,
                    text=True,
                )

            for target in ("validating", "review_pending"):
                result = cli(
                    "transition-artifact",
                    "--run-dir",
                    str(run_dir),
                    "--artifact",
                    str(artifact_path),
                    "--to",
                    target,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
            self._write_gate(run_dir, "G4")
            self._write_review_report(run_dir)
            result = cli(
                "transition-artifact",
                "--run-dir",
                str(run_dir),
                "--artifact",
                str(artifact_path),
                "--to",
                "approved",
                "--quality-status",
                "passed",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self._write_gate(run_dir, "G5")
            result = cli(
                "transition-artifact",
                "--run-dir",
                str(run_dir),
                "--artifact",
                str(artifact_path),
                "--to",
                "published",
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            result = cli("verify-lifecycle", "--run-dir", str(run_dir))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["status"], "pass")


class LedgerSignatureTest(unittest.TestCase):
    def test_signature_detects_ledger_tampering(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")
            with mock.patch.dict(
                os.environ, {"ATD_LEDGER_KEY": "test-key"}, clear=False
            ):
                transition_artifact_in_run(
                    run_dir, artifact_path, "validating"
                )
                run = json.loads(
                    (run_dir / "run.json").read_text(encoding="utf-8")
                )
                self.assertEqual(
                    run["artifacts_signature"]["algorithm"], "hmac-sha256"
                )
                self.assertEqual(
                    verify_lifecycle(run_dir)["status"], "pass"
                )

                run["artifacts"][0]["content_hash"] = "sha256:" + "f" * 64
                (run_dir / "run.json").write_text(
                    json.dumps(run), encoding="utf-8"
                )
                result = verify_lifecycle(run_dir)
                self.assertEqual(result["status"], "fail")
                self.assertTrue(
                    any("签名" in error for error in result["errors"])
                )

    def test_signed_ledger_requires_key_to_verify(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            artifact_path = run_dir / "artifacts" / "conflict-ir.json"
            artifact_path.write_text(json.dumps(envelope()), encoding="utf-8")
            with mock.patch.dict(
                os.environ, {"ATD_LEDGER_KEY": "test-key"}, clear=False
            ):
                transition_artifact_in_run(
                    run_dir, artifact_path, "validating"
                )

            with mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("ATD_LEDGER_KEY", None)
                result = verify_lifecycle(run_dir)
            self.assertEqual(result["status"], "fail")
            self.assertTrue(
                any("ATD_LEDGER_KEY" in error for error in result["errors"])
            )


if __name__ == "__main__":
    unittest.main()
