"""创建确定性运行目录和输入清单。"""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

from .common import sha256_file, utc_now, validate_identifier, write_json_atomic
from .versions import load_versions

DEFAULT_PHASES = (
    "A1", "A2", "A3", "A4", "A4.5", "A5", "A5.5", "A6", "A7", "A7.5",
    "A8", "A9",
)
CHANGE_PHASES = (
    "C1", "C2", "C3", "C3.5", "C4", "C5", "C5B", "C6", "C6B", "C7"
)


def default_run_id() -> str:
    return "RUN-" + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")


def init_run(
    root: Path,
    project_id: str,
    run_id: str | None,
    docs: list[Path],
    dag: str = "first-design",
) -> Path:
    if dag not in ("first-design", "change"):
        raise ValueError(f"不支持的 dag：{dag}")
    run_id = validate_identifier(run_id or default_run_id(), "run_id")
    project_id = validate_identifier(project_id, "project_id")
    versions = load_versions()
    run_dir = Path(root) / "projects" / project_id / "runs" / run_id
    if run_dir.exists():
        raise FileExistsError(f"运行目录已存在：{run_dir}")

    for subdir in ("artifacts", "gates", "logs", "final", "inputs"):
        (run_dir / subdir).mkdir(parents=True, exist_ok=True)

    inputs = []
    for doc in docs:
        doc = Path(doc)
        if not doc.is_file():
            raise FileNotFoundError(doc)
        inputs.append(
            {
                "path": str(doc),
                "name": doc.name,
                "size": doc.stat().st_size,
                "sha256": sha256_file(doc),
            }
        )

    write_json_atomic(
        run_dir / "inputs" / "manifest.json",
        {
            "run_id": run_id,
            "project_id": project_id,
            "documents": inputs,
            "created_at": utc_now(),
        },
    )

    run = {
        "run_id": run_id,
        "project_id": project_id,
        "task_id": run_id,
        "dag": dag,
        "state": "running",
        "created_at": utc_now(),
        "schema_version": versions.get("core_schema_version", "1.0"),
        "tool_contract_version": versions.get("tool_contract_version", "1.0"),
        "coverage_profile": "obligation-v1",
        "inputs": inputs,
        "phases": {
            phase: {"status": "pending"}
            for phase in (CHANGE_PHASES if dag == "change" else DEFAULT_PHASES)
        },
        "artifacts": [],
        "gates": {},
    }
    write_json_atomic(run_dir / "run.json", run)
    return run_dir
