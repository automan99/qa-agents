"""持久化运行阶段与门禁状态。"""
from __future__ import annotations

from pathlib import Path

from .common import load_json, utc_now, write_json_atomic


def _load_run(run_dir: Path) -> dict:
    return load_json(Path(run_dir) / "run.json")


def _save_run(run_dir: Path, run: dict) -> None:
    run["updated_at"] = utc_now()
    write_json_atomic(Path(run_dir) / "run.json", run)


def update_phase(run_dir: Path, phase: str, status: str) -> dict:
    run = _load_run(run_dir)
    phases = run.setdefault("phases", {})
    info = {**phases.get(phase, {}), "status": status}
    if status == "running":
        info.setdefault("started_at", utc_now())
    elif status in ("passed", "failed", "skipped"):
        info.setdefault("finished_at", utc_now())
    phases[phase] = info
    _save_run(run_dir, run)
    return run


def record_gate(run_dir: Path, gate: str, status: str) -> dict:
    run = _load_run(run_dir)
    gates = run.setdefault("gates", {})
    gates[gate] = status
    _save_run(run_dir, run)
    return run
