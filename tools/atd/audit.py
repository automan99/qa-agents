"""为运行生成标准 JSONL 审计事件。"""
from __future__ import annotations

import json
from pathlib import Path

from .common import utc_now


def _audit_path(run_dir: Path) -> Path:
    return Path(run_dir) / "logs" / "audit.jsonl"


def append_event(run_dir: Path, event: dict) -> dict:
    path = _audit_path(run_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    record = {"timestamp": utc_now(), **event}
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    return record


def read_events(run_dir: Path) -> list[dict]:
    path = _audit_path(run_dir)
    if not path.exists():
        return []
    events: list[dict] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            data = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(data, dict):
            events.append(data)
    return events
