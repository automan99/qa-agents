"""构建确定性的运行状态摘要。

所有字段都来自本地运行产物，且输出顺序稳定，供控制台与对话卡片共用。
缺失或格式错误的文件不贡献任何数据，也不会让状态构建崩溃。
"""
from __future__ import annotations

import json
from pathlib import Path

from .audit import read_events
from .common import load_json

_TERMINAL_GATE_STATUSES = ("fail", "failed", "blocked")


def _load_optional_json(path: Path) -> dict | None:
    try:
        return load_json(path)
    except (OSError, ValueError, json.JSONDecodeError):
        return None


def _copy_phases(raw: object) -> dict[str, dict]:
    phases: dict[str, dict] = {}
    if not isinstance(raw, dict):
        return phases
    for phase, info in raw.items():
        if not isinstance(info, dict):
            continue
        entry: dict = {}
        for key in ("status", "started_at", "finished_at"):
            if key in info:
                entry[key] = info[key]
        phases[phase] = entry
    return phases


def _compute_active_phases(events: list[dict]) -> list[str]:
    active: list[str] = []
    for event in events:
        phase = event.get("phase")
        if not isinstance(phase, str):
            continue
        kind = event.get("event")
        if kind == "phase_started":
            if phase not in active:
                active.append(phase)
        elif kind == "phase_finished":
            if phase in active:
                active.remove(phase)
    return active


def _module_progress(run_dir: Path) -> dict:
    plan = _load_optional_json(run_dir / "artifacts" / "module-plan.json") or {}
    plan_modules = plan.get("modules")
    total = len(plan_modules) if isinstance(plan_modules, dict) else 0

    progress = _load_optional_json(run_dir / "artifacts" / "module-progress.json") or {}
    modules = progress.get("modules")
    if not isinstance(modules, dict):
        modules = {}

    finished = 0
    running: list[str] = []
    for name, info in modules.items():
        status = info.get("status") if isinstance(info, dict) else None
        if status == "passed":
            finished += 1
        elif status == "running" and isinstance(name, str):
            running.append(name)

    return {
        "total_modules": total,
        "finished_modules": finished,
        "running_modules": sorted(running),
    }


def _pending_decisions(
    run_dir: Path, events: list[dict], gates: dict
) -> list[dict]:
    decisions: list[dict] = []

    for event in events:
        if event.get("event") == "decision_required":
            decisions.append(
                {"source": "event", "message": event.get("message", "")}
            )

    conflict_ir = _load_optional_json(run_dir / "artifacts" / "conflict-ir.json") or {}
    conflicts = conflict_ir.get("conflicts")
    if isinstance(conflicts, list):
        for conflict in conflicts:
            if isinstance(conflict, dict) and conflict.get("status") == "open":
                decisions.append(
                    {
                        "source": "conflict_ir",
                        "id": conflict.get("id", ""),
                        "message": conflict.get("description", ""),
                    }
                )

    rule_conflicts = _load_optional_json(run_dir / "gates" / "rule-conflicts.json") or {}
    rule_list = rule_conflicts.get("conflicts")
    if isinstance(rule_list, list):
        for conflict in rule_list:
            decisions.append({"source": "rule_conflicts", "message": str(conflict)})

    for gate, status in gates.items():
        if status in _TERMINAL_GATE_STATUSES:
            decisions.append(
                {"source": "gate", "id": gate, "message": f"{gate} {status}"}
            )

    return decisions


def build_run_status(run_dir: Path) -> dict:
    run_dir = Path(run_dir)
    run = _load_optional_json(run_dir / "run.json") or {}
    try:
        events = read_events(run_dir)
    except (OSError, UnicodeDecodeError):
        events = []
    phases = _copy_phases(run.get("phases"))

    gates_raw = run.get("gates")
    gates = dict(gates_raw) if isinstance(gates_raw, dict) else {}

    active_phases = _compute_active_phases(events)
    if active_phases:
        current_phase: str | None = active_phases[-1]
    else:
        current_phase = None
        for phase, info in phases.items():
            if info.get("status") == "running":
                current_phase = phase

    last_event_at = events[-1].get("timestamp") if events else None

    return {
        "run_id": run.get("run_id", ""),
        "project_id": run.get("project_id", ""),
        "dag": run.get("dag", ""),
        "state": run.get("state", ""),
        "current_phase": current_phase,
        "active_phases": active_phases,
        "phases": phases,
        "gates": gates,
        "progress": _module_progress(run_dir),
        "pending_decisions": _pending_decisions(run_dir, events, gates),
        "last_event_at": last_event_at,
    }
