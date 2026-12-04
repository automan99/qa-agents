import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tools.atd.lifecycle import verify_lifecycle
from tools.atd.migrate import migrate_run

ROOT = Path(__file__).resolve().parents[3]
CLI = ROOT / "tools" / "atd" / "cli.py"
HASH = "sha256:" + "0" * 64


def artifact(artifact_id: str, status: str = "approved") -> dict:
    return {
        "artifact_id": artifact_id,
        "artifact_type": "conflict_ir",
        "schema_version": "1.0",
        "project_id": "P1",
        "task_id": "T1",
        "source_refs": [{"document": "PRD-1@v1"}],
        "created_by": "legacy",
        "created_at": "2026-12-04T10:00:00Z",
        "version": 1,
        "content_hash": HASH,
        "status": status,
        "quality_status": "passed" if status != "draft" else "pending",
        "lineage": [],
        "supersedes": None,
        "conflicts": [],
    }


def write_run(run_dir: Path) -> None:
    (run_dir / "artifacts").mkdir(parents=True)
    (run_dir / "gates").mkdir()
    (run_dir / "run.json").write_text(
        json.dumps(
            {
                "run_id": "R1",
                "project_id": "P1",
                "task_id": "R1",
                "dag": "first-design",
                "artifacts": [],
                "gates": {},
            }
        ),
        encoding="utf-8",
    )


class MigrateTest(unittest.TestCase):
    def test_dry_run_reports_without_changing_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            path = run_dir / "artifacts" / "legacy.json"
            path.write_text(json.dumps(artifact("CF-IR-1")), encoding="utf-8")
            before = path.read_text(encoding="utf-8")

            report = migrate_run(run_dir, apply=False)
            self.assertEqual(report["status"], "pass", report["errors"])
            self.assertFalse(report["applied"])
            action = report["actions"][0]
            self.assertTrue(action["sealed"])
            self.assertTrue(action["ledger_added"])
            self.assertEqual(path.read_text(encoding="utf-8"), before)
            run = json.loads(
                (run_dir / "run.json").read_text(encoding="utf-8")
            )
            self.assertEqual(run["artifacts"], [])

    def test_apply_seals_and_records_legacy_artifact(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            path = run_dir / "artifacts" / "legacy.json"
            path.write_text(json.dumps(artifact("CF-IR-1")), encoding="utf-8")

            report = migrate_run(run_dir, apply=True)
            self.assertEqual(report["status"], "pass", report["errors"])
            self.assertTrue(report["applied"])
            migrated = json.loads(path.read_text(encoding="utf-8"))
            self.assertNotEqual(migrated["content_hash"], HASH)
            self.assertEqual(migrated["status"], "approved")
            run = json.loads(
                (run_dir / "run.json").read_text(encoding="utf-8")
            )
            self.assertEqual(run["artifacts"][0]["artifact_id"], "CF-IR-1")
            self.assertEqual(run["migrations"][0]["name"], "lifecycle-hash-v1")
            self.assertEqual(verify_lifecycle(run_dir)["status"], "pass")

    def test_draft_artifact_is_left_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            path = run_dir / "artifacts" / "draft.json"
            path.write_text(
                json.dumps(artifact("CF-IR-2", status="draft")),
                encoding="utf-8",
            )
            report = migrate_run(run_dir, apply=True)
            self.assertEqual(report["status"], "pass", report["errors"])
            self.assertFalse(report["actions"][0]["sealed"])
            self.assertFalse(report["actions"][0]["ledger_added"])
            data = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(data["content_hash"], HASH)

    def test_tampered_ledgered_artifact_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            path = run_dir / "artifacts" / "bad.json"
            path.write_text(json.dumps(artifact("CF-IR-3")), encoding="utf-8")
            run = json.loads(
                (run_dir / "run.json").read_text(encoding="utf-8")
            )
            run["artifacts"] = [
                {
                    "artifact_id": "CF-IR-3",
                    "path": "artifacts/bad.json",
                    "content_hash": "sha256:" + "f" * 64,
                }
            ]
            (run_dir / "run.json").write_text(
                json.dumps(run), encoding="utf-8"
            )

            report = migrate_run(run_dir, apply=True)
            self.assertEqual(report["status"], "fail")
            self.assertTrue(report["errors"])
            data = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(data["content_hash"], HASH)

    def test_migrate_cli(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            path = run_dir / "artifacts" / "legacy.json"
            path.write_text(json.dumps(artifact("CF-IR-4")), encoding="utf-8")
            result = subprocess.run(
                [
                    sys.executable,
                    str(CLI),
                    "migrate-run",
                    "--run-dir",
                    str(run_dir),
                    "--apply",
                ],
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            report = json.loads(result.stdout)
            self.assertTrue(report["applied"])


if __name__ == "__main__":
    unittest.main()
