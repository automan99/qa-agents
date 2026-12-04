import json
import tempfile
import threading
import unittest
from pathlib import Path

from tools.atd.lifecycle import (
    recover_lifecycle,
    seal_artifact,
    transition_artifact_in_run,
    verify_lifecycle,
)
from tools.atd.locking import LockTimeout, run_lock

HASH = "sha256:" + "0" * 64


def artifact(artifact_id: str) -> dict:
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


class LockingTest(unittest.TestCase):
    def test_lock_blocks_second_holder(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            run_dir.mkdir()
            acquired = threading.Event()
            release = threading.Event()

            def holder():
                with run_lock(run_dir, timeout=5):
                    acquired.set()
                    release.wait(2)

            thread = threading.Thread(target=holder)
            thread.start()
            self.assertTrue(acquired.wait(2))
            with self.assertRaises(LockTimeout):
                with run_lock(run_dir, timeout=0.2):
                    pass
            release.set()
            thread.join(2)
            self.assertFalse(thread.is_alive())

    def test_concurrent_transitions_record_both_ledger_entries(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            paths = []
            for index in (1, 2):
                path = run_dir / "artifacts" / f"conflict-{index}.json"
                path.write_text(
                    json.dumps(artifact(f"CF-IR-{index}")), encoding="utf-8"
                )
                paths.append(path)

            barrier = threading.Barrier(2)
            failures = []

            def worker(path: Path):
                try:
                    barrier.wait(2)
                    transition_artifact_in_run(run_dir, path, "validating")
                except Exception as exc:  # pragma: no cover - asserted below
                    failures.append(exc)

            threads = [
                threading.Thread(target=worker, args=(path,)) for path in paths
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(5)

            self.assertEqual(failures, [])
            run = json.loads(
                (run_dir / "run.json").read_text(encoding="utf-8")
            )
            ledger_ids = {item["artifact_id"] for item in run["artifacts"]}
            self.assertEqual(ledger_ids, {"CF-IR-1", "CF-IR-2"})
            for path in paths:
                data = json.loads(path.read_text(encoding="utf-8"))
                self.assertEqual(data["status"], "validating")

    def test_recover_lifecycle_completes_pending_transaction(self):
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run"
            write_run(run_dir)
            path = run_dir / "artifacts" / "conflict-1.json"
            data = artifact("CF-IR-1")
            data["status"] = "validating"
            seal_artifact(data)
            path.write_text(json.dumps(data), encoding="utf-8")
            relative = path.relative_to(run_dir).as_posix()
            (run_dir / ".lifecycle-tx.json").write_text(
                json.dumps(
                    {
                        "artifact_path": relative,
                        "artifact_id": "CF-IR-1",
                        "content_hash": data["content_hash"],
                    }
                ),
                encoding="utf-8",
            )

            recovered = recover_lifecycle(run_dir)
            self.assertEqual(recovered, [relative])
            self.assertFalse((run_dir / ".lifecycle-tx.json").exists())
            run = json.loads(
                (run_dir / "run.json").read_text(encoding="utf-8")
            )
            self.assertEqual(run["artifacts"][0]["artifact_id"], "CF-IR-1")
            self.assertEqual(verify_lifecycle(run_dir)["status"], "pass")


if __name__ == "__main__":
    unittest.main()
