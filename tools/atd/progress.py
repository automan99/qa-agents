"""记录按模块 fan-out 的进度。"""
from __future__ import annotations

from pathlib import Path

from .common import load_json, utc_now, write_json_atomic
from .events import emit_event


def _path(run_dir: Path) -> Path:
    return Path(run_dir) / "artifacts" / "module-progress.json"


def load_module_progress(run_dir: Path) -> dict:
    path = _path(run_dir)
    if not path.exists():
        return {"modules": {}}
    data = load_json(path)
    modules = data.get("modules")
    return {"modules": modules if isinstance(modules, dict) else {}}


def update_module(
    run_dir: Path, phase: str, module: str, status: str, *, agent: str | None = None
) -> dict:
    data = load_module_progress(run_dir)
    entry = {**data["modules"].get(module, {}), "phase": phase, "status": status}
    if status == "running":
        entry.setdefault("started_at", utc_now())
    elif status in ("passed", "failed"):
        entry.setdefault("finished_at", utc_now())
    data["modules"][module] = entry
    write_json_atomic(_path(run_dir), data)
    event = "module_started" if status == "running" else "module_finished"
    emit_event(
        run_dir, event, phase=phase, module=module, agent=agent, status=status,
    )
    return entry
