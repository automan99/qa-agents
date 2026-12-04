"""工具平面命令与评估共用的产物加载逻辑。"""
from __future__ import annotations

import json
from pathlib import Path

from .common import load_json


def load_run_artifacts(run_dir: Path) -> dict[str, dict]:
    """加载顶层产物 JSON，并合并重复的列表字段。"""
    artifacts: dict[str, dict] = {}
    for path in sorted((Path(run_dir) / "artifacts").glob("*.json")):
        try:
            data = load_json(path)
        except (OSError, ValueError, json.JSONDecodeError):
            continue
        artifact_type = data.get("artifact_type")
        if not artifact_type or artifact_type == "traceability":
            continue
        if artifact_type not in artifacts:
            artifacts[artifact_type] = data
            continue
        existing = artifacts[artifact_type]
        for key, value in data.items():
            if isinstance(value, list) and isinstance(existing.get(key), list):
                existing[key].extend(value)
    return artifacts
