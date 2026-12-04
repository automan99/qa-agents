"""把旧式运行迁移到标准内容哈希和生命周期台账。"""
from __future__ import annotations

from pathlib import Path

from .common import load_json, utc_now, write_json_atomic
from .lifecycle import (
    _recover_lifecycle_locked,
    _update_ledger,
    compute_content_hash,
    verify_content_hash,
)
from .locking import run_lock

MIGRATION_NAME = "lifecycle-hash-v1"
ANCILLARY_FILES = {
    "module-groups.json",
    "module-plan.json",
    "module-progress.json",
    "change-plan.json",
    "assembly-narrative.json",
    "rule-conflicts.json",
}


def migrate_run(run_dir: Path, apply: bool = False) -> dict:
    """封存旧式非草稿产物，并补齐缺失的台账条目。

    默认只做 dry-run。若非草稿产物已存储的哈希与台账不一致，就视为被篡改，绝不会重写。"""
    run_dir = Path(run_dir).resolve()
    actions: list[dict] = []
    errors: list[str] = []

    with run_lock(run_dir):
        _recover_lifecycle_locked(run_dir)
        run = load_json(run_dir / "run.json")
        ledger = {
            str(item.get("artifact_id")): item
            for item in run.get("artifacts", []) or []
            if isinstance(item, dict) and item.get("artifact_id")
        }

        for path in sorted((run_dir / "artifacts").glob("*.json")):
            if path.name in ANCILLARY_FILES:
                continue
            try:
                data = load_json(path)
            except (OSError, ValueError):
                errors.append(f"{path.name}：JSON 无效")
                continue
            if not data.get("artifact_type"):
                continue
            relative = path.relative_to(run_dir).as_posix()
            artifact_id = data.get("artifact_id")
            action = {
                "artifact_id": artifact_id,
                "path": relative,
                "status": data.get("status"),
                "sealed": False,
                "ledger_added": False,
            }
            if data.get("status") == "draft":
                actions.append(action)
                continue
            if not artifact_id:
                errors.append(f"{relative}：非草稿产物缺少 artifact_id")
                actions.append(action)
                continue

            expected = compute_content_hash(data)
            current = data.get("content_hash")
            entry = ledger.get(str(artifact_id))
            if current != expected:
                if entry is not None:
                    errors.append(
                        f"{relative}：content_hash 与台账不一致；"
                        "拒绝迁移可能被篡改的产物"
                    )
                    actions.append(action)
                    continue
                action["sealed"] = True
                if apply:
                    data["content_hash"] = expected
                    write_json_atomic(path, data)
                current = expected

            if entry is None:
                action["ledger_added"] = True
                if apply:
                    _update_ledger(run, data, relative)
            elif entry.get("content_hash") != current:
                errors.append(
                    f"{relative}：迁移后台账 content_hash 不一致"
                )
            actions.append(action)

        if apply and any(
            action["sealed"] or action["ledger_added"] for action in actions
        ):
            run.setdefault("migrations", []).append(
                {"name": MIGRATION_NAME, "applied_at": utc_now()}
            )
            run["updated_at"] = utc_now()
            write_json_atomic(run_dir / "run.json", run)

    return {
        "status": "pass" if not errors else "fail",
        "applied": apply,
        "migration": MIGRATION_NAME,
        "actions": actions,
        "errors": errors,
    }


def verify_run(run_dir: Path) -> list[str]:
    """报告任何哈希已与载荷对不上的产物。"""
    errors: list[str] = []
    for path in sorted((Path(run_dir) / "artifacts").glob("*.json")):
        if path.name in ANCILLARY_FILES:
            continue
        try:
            data = load_json(path)
        except (OSError, ValueError):
            errors.append(f"{path.name}：JSON 无效")
            continue
        if data.get("artifact_type"):
            errors.extend(
                f"{path.name}: {error}" for error in verify_content_hash(data)
            )
    return errors
