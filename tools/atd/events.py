"""为运行生成结构化进度事件。"""
from __future__ import annotations

from pathlib import Path

from .audit import append_event

EVENT_KINDS = frozenset({
    "phase_started", "phase_finished",
    "module_started", "module_finished",
    "gate_evaluated", "artifact_written", "decision_required",
})


def emit_event(
    run_dir: Path,
    event: str,
    *,
    phase: str,
    agent: str | None = None,
    module: str | None = None,
    status: str | None = None,
    message: str | None = None,
    artifact: str | None = None,
) -> dict:
    if event not in EVENT_KINDS:
        raise ValueError(f"未知事件类型：{event}")
    record = {"event": event, "phase": phase}
    for key, value in (
        ("agent", agent), ("module", module), ("status", status),
        ("message", message), ("artifact", artifact),
    ):
        if value is not None:
            record[key] = value
    return append_event(Path(run_dir), record)
