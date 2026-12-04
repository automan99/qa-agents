"""在工具平面接收之前，校验模型/代理返回的 JSON。"""
from __future__ import annotations

import json
from pathlib import Path

from .common import load_json
from .validate import schema_for_artifact, validate_artifact

SCHEMAS_DIR = Path(__file__).resolve().parents[2] / "schemas"


def validate_model_output(
    path: Path, artifact_type: str | None = None
) -> dict:
    """把一份模型响应校验为草稿产物。

    代理只能产出 ``status: draft`` 产物；生命周期迁移属于确定性工具平面。"""
    path = Path(path)
    errors: list[str] = []
    try:
        data = load_json(path)
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        return {
            "status": "fail",
            "artifact_type": artifact_type,
            "file": str(path),
            "errors": [f"JSON 无效：{exc}"],
        }

    resolved_type = artifact_type or data.get("artifact_type")
    if not resolved_type:
        errors.append("缺少 artifact_type")
    else:
        try:
            schema_path = schema_for_artifact(str(resolved_type), SCHEMAS_DIR)
        except ValueError as exc:
            errors.append(str(exc))
        else:
            errors.extend(validate_artifact(data, schema_path, SCHEMAS_DIR))

    status = data.get("status")
    if status != "draft":
        errors.append(
            f"模型输出必须使用 status 'draft'，实际为 {status!r}"
        )

    return {
        "status": "pass" if not errors else "fail",
        "artifact_type": resolved_type,
        "file": str(path),
        "errors": errors,
    }
