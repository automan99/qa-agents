"""把旧式运行迁移到标准内容哈希、生命周期台账和覆盖义务 profile。"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from .artifacts import load_run_artifacts
from .common import load_json, utc_now, write_json_atomic
from .coverage import build_ledger, derive_obligations, load_catalog
from .lifecycle import (
    _recover_lifecycle_locked,
    _update_ledger,
    compute_content_hash,
    seal_artifact,
    verify_content_hash,
)
from .locking import run_lock

ROOT = Path(__file__).resolve().parents[2]
COVERAGE_CATALOG = ROOT / "coverage" / "catalog.yaml"
COVERAGE_PROFILE = "obligation-v1"
COVERAGE_MIGRATION_NAME = "coverage-profile-v1"
COVERAGE_LEDGER_FILE = "coverage-obligation-ir.json"
COVERAGE_LEDGER_ARTIFACT = "coverage_obligation_ir"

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


# ---------------------------------------------------------------------------
# 覆盖 profile 迁移
# ---------------------------------------------------------------------------


def _coverage_source_artifacts(artifacts: dict) -> dict:
    """移除覆盖治理自身产物和运行元数据，只保留可推导义务的来源 IR。"""
    return {
        key: value
        for key, value in artifacts.items()
        if isinstance(key, str)
        and not key.startswith("coverage_")
        and key not in {"run", "run_json", "run_manifest", "run_metadata"}
    }


def _deprecated_exclusions(artifacts: dict) -> list[dict]:
    """记录来源中已废弃的行，避免分母在迁移时被静默删除。"""
    exclusions: list[dict] = []
    for artifact_type in sorted(artifacts):
        data = artifacts[artifact_type]
        if not isinstance(data, dict):
            continue
        if data.get("status") == "deprecated":
            exclusions.append(
                {
                    "artifact_type": artifact_type,
                    "field": "artifact",
                    "row_id": str(
                        data.get("artifact_id") or artifact_type
                    ),
                    "reason": "deprecated",
                }
            )
        for field in sorted(data):
            rows = data.get(field)
            if not isinstance(rows, list):
                continue
            for index, row in enumerate(rows):
                if not isinstance(row, dict):
                    continue
                if not (
                    row.get("status") == "deprecated"
                    or row.get("deprecated") is True
                ):
                    continue
                row_id = None
                for key in (
                    "id",
                    "rule_id",
                    "case_id",
                    "point_id",
                    "operation_id",
                    "name",
                ):
                    value = row.get(key)
                    if isinstance(value, str) and value:
                        row_id = value
                        break
                exclusions.append(
                    {
                        "artifact_type": artifact_type,
                        "field": field,
                        "row_id": row_id or f"{field}[{index}]",
                        "reason": "deprecated",
                    }
                )
    exclusions.sort(
        key=lambda entry: (
            entry["artifact_type"],
            entry["field"],
            entry["row_id"],
        )
    )
    return exclusions


def _build_coverage_artifact(
    run: dict,
    ledger: dict,
    existing: object,
    generated_at: str,
    catalog_version: str,
) -> dict:
    envelope = existing if isinstance(existing, dict) else {}
    run_id = str(run.get("run_id") or "RUN")
    artifact = dict(ledger)
    artifact.update(
        {
            "artifact_id": envelope.get("artifact_id")
            or f"COB-IR-{run_id}",
            "artifact_type": COVERAGE_LEDGER_ARTIFACT,
            "schema_version": envelope.get("schema_version") or "1.0",
            "project_id": str(
                envelope.get("project_id")
                or run.get("project_id")
                or "UNKNOWN"
            ),
            "task_id": str(
                envelope.get("task_id")
                or run.get("task_id")
                or run_id
            ),
            "source_refs": envelope.get("source_refs")
            or [
                {
                    "document": "coverage-catalog",
                    "version": catalog_version,
                }
            ],
            "created_by": envelope.get("created_by") or "atd-migrate",
            "created_at": envelope.get("created_at") or generated_at,
            "version": envelope.get("version") or 1,
            "status": envelope.get("status") or "draft",
            "quality_status": envelope.get("quality_status")
            or "pending",
            "lineage": envelope.get("lineage") or [],
            "supersedes": envelope.get("supersedes"),
        }
    )
    seal_artifact(artifact)
    return artifact


def _coverage_migration_locked(run_dir: Path, apply: bool) -> dict:
    run_path = run_dir / "run.json"
    errors: list[str] = []
    if not run_path.is_file():
        return {
            "status": "fail",
            "applied": False,
            "migration": COVERAGE_MIGRATION_NAME,
            "coverage_profile": COVERAGE_PROFILE,
            "actions": [],
            "summary": {},
            "pending": [],
            "exclusions": [],
            "errors": [f"缺少 run.json：{run_path}"],
        }

    try:
        run = load_json(run_path)
    except (OSError, ValueError):
        run = None
    if not isinstance(run, dict):
        return {
            "status": "fail",
            "applied": False,
            "migration": COVERAGE_MIGRATION_NAME,
            "coverage_profile": COVERAGE_PROFILE,
            "actions": [],
            "summary": {},
            "pending": [],
            "exclusions": [],
            "errors": ["run.json：顶层必须是对象"],
        }

    artifacts = load_run_artifacts(run_dir)
    source_artifacts = _coverage_source_artifacts(artifacts)
    generated_at = (
        run.get("created_at")
        if isinstance(run.get("created_at"), str)
        and run.get("created_at")
        else "1970-01-01T00:00:00Z"
    )

    ledger: dict = {}
    try:
        catalog = load_catalog(COVERAGE_CATALOG)
        catalog_version = str(catalog.get("catalog_version") or "unknown")
        obligations = derive_obligations(source_artifacts, catalog)
        ledger = build_ledger(
            obligations,
            source_artifacts,
            catalog_version=catalog_version,
            generated_at=generated_at,
        )
        ledger["exclusions"] = _deprecated_exclusions(source_artifacts)
    except Exception as exc:  # noqa: BLE001 - 迁移必须报告而绝不半途写入
        errors.append(f"覆盖义务生成失败：{exc}")
        catalog_version = "unknown"

    if not ledger and not errors:
        errors.append("覆盖义务生成失败：台账为空")
    if not errors and not source_artifacts:
        errors.append(
            "没有可解析的结构化来源 IR；拒绝写入零分母台账以免伪造覆盖"
        )
    if not errors and not ledger.get("obligations"):
        errors.append(
            "目录未生成任何覆盖义务；请先补齐结构化来源 IR 后重试"
        )

    previous_profile = run.get("coverage_profile")
    existing = artifacts.get(COVERAGE_LEDGER_ARTIFACT)
    artifact = None
    if ledger and not errors:
        artifact = _build_coverage_artifact(
            run, ledger, existing, generated_at, catalog_version
        )

    actions: list[dict] = [
        {
            "action": "set_coverage_profile",
            "from": previous_profile,
            "to": COVERAGE_PROFILE,
        }
    ]
    pending_ids: list[str] = []
    if artifact is not None:
        pending_ids = sorted(
            str(obligation.get("obligation_id"))
            for obligation in ledger.get("obligations", [])
            if isinstance(obligation, dict)
            and obligation.get("status") == "pending"
        )
        actions.append(
            {
                "action": "write_ledger",
                "path": f"artifacts/{COVERAGE_LEDGER_FILE}",
                "written": bool(apply),
                "summary": ledger.get("summary") or {},
                "pending": pending_ids,
                "exclusions": ledger.get("exclusions") or [],
            }
        )
    if ledger.get("exclusions"):
        actions.append(
            {
                "action": "record_deprecated_exclusions",
                "count": len(ledger["exclusions"]),
                "written": bool(apply),
            }
        )

    if apply and not errors and artifact is not None:
        write_json_atomic(
            run_dir / "artifacts" / COVERAGE_LEDGER_FILE, artifact
        )
        run["coverage_profile"] = COVERAGE_PROFILE
        migrations = [
            entry
            for entry in run.setdefault("migrations", [])
            if not (
                isinstance(entry, dict)
                and entry.get("name") == COVERAGE_MIGRATION_NAME
            )
        ]
        migrations.append(
            {
                "name": COVERAGE_MIGRATION_NAME,
                "applied_at": utc_now(),
            }
        )
        run["migrations"] = migrations
        run["updated_at"] = utc_now()
        write_json_atomic(run_path, run)

    return {
        "status": "pass" if not errors else "fail",
        "applied": bool(apply and not errors),
        "migration": COVERAGE_MIGRATION_NAME,
        "coverage_profile": COVERAGE_PROFILE,
        "previous_profile": previous_profile,
        "actions": actions,
        "summary": ledger.get("summary") or {},
        "pending": pending_ids,
        "exclusions": ledger.get("exclusions") or [],
        "errors": errors,
    }


def migrate_coverage_profile(run_dir: Path, apply: bool = False) -> dict:
    """把旧运行迁到 ``obligation-v1`` 覆盖 profile。

    默认 dry-run：只报告将写入的 profile、由可解析结构化事实生成的义务台账
    和无法推导、需要人工确认的 ``pending`` 义务，不修改任何文件。``apply=True``
    时设置 ``run.json.coverage_profile`` 并写出确定性台账；已废弃来源记录到
    ``exclusions[]``，不会从来源中删除，因此分母不会在迁移时被悄悄降低。
    """
    run_dir = Path(run_dir).resolve()
    if apply:
        with run_lock(run_dir):
            return _coverage_migration_locked(run_dir, apply=True)
    return _coverage_migration_locked(run_dir, apply=False)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python3 -m tools.atd.migrate",
        description="把旧运行迁移到覆盖义务 profile",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)
    coverage = subparsers.add_parser(
        "coverage-profile", help="迁移 run.json 的 coverage_profile"
    )
    coverage.add_argument("--run-dir", required=True)
    coverage.add_argument("--apply", action="store_true")
    args = parser.parse_args(argv)

    if args.command == "coverage-profile":
        result = migrate_coverage_profile(
            Path(args.run_dir), apply=args.apply
        )
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result["status"] == "pass" else 1
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
