"""产物生命周期迁移、内容封存和不可变性校验。"""
from __future__ import annotations

import copy
import hmac
import json
import os
from pathlib import Path

from .common import load_json, sha256_file, sha256_text, utc_now, write_json_atomic
from .locking import run_lock
from .validate import schema_for_artifact, validate_artifact

ENVELOPE_FIELDS = frozenset(
    {
        "artifact_id",
        "artifact_type",
        "schema_version",
        "project_id",
        "task_id",
        "source_refs",
        "created_by",
        "created_at",
        "version",
        "content_hash",
        "status",
        "quality_status",
        "lineage",
        "supersedes",
    }
)

STATUSES = (
    "draft",
    "validating",
    "review_pending",
    "approved",
    "published",
    "superseded",
    "deprecated",
)

TRANSITIONS: dict[str, set[str]] = {
    "draft": {"validating"},
    "validating": {"review_pending"},
    "review_pending": {"approved"},
    "approved": {"published"},
    "published": {"superseded", "deprecated"},
    "superseded": set(),
    "deprecated": set(),
}

ANCILLARY_FILES = {
    "module-groups.json",
    "module-plan.json",
    "module-progress.json",
    "change-plan.json",
    "assembly-narrative.json",
    "rule-conflicts.json",
}

SCHEMAS_DIR = Path(__file__).resolve().parents[2] / "schemas"
TRANSACTION_FILE = ".lifecycle-tx.json"
LEDGER_KEY_ENV = "ATD_LEDGER_KEY"


def _ledger_value(entries: list, key: str) -> str:
    payload = json.dumps(
        entries,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    return hmac.new(
        key.encode("utf-8"), payload.encode("utf-8"), "sha256"
    ).hexdigest()


def _sign_ledger(run: dict) -> dict:
    key = os.environ.get(LEDGER_KEY_ENV)
    if key:
        run["artifacts_signature"] = {
            "algorithm": "hmac-sha256",
            "value": _ledger_value(run.get("artifacts", []), key),
        }
    return run


def _verify_ledger_signature(run: dict) -> list[str]:
    signature = run.get("artifacts_signature")
    key = os.environ.get(LEDGER_KEY_ENV)
    if key:
        if not run.get("artifacts"):
            return []
        if not isinstance(signature, dict) or signature.get(
            "algorithm"
        ) != "hmac-sha256":
            return ["缺少台账签名（已设置 ATD_LEDGER_KEY）"]
        expected = _ledger_value(run.get("artifacts", []), key)
        if not hmac.compare_digest(
            str(signature.get("value", "")), expected
        ):
            return ["台账签名不匹配"]
    elif signature is not None:
        return ["台账已签名，但未设置 ATD_LEDGER_KEY"]
    return []


def payload_of(artifact: dict) -> dict:
    return {
        key: value
        for key, value in artifact.items()
        if key not in ENVELOPE_FIELDS
    }


def compute_content_hash(artifact: dict) -> str:
    payload = payload_of(artifact)
    return sha256_text(
        json.dumps(
            payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        )
    )


def seal_artifact(artifact: dict) -> dict:
    artifact["content_hash"] = compute_content_hash(artifact)
    return artifact


def verify_content_hash(artifact: dict) -> list[str]:
    expected = compute_content_hash(artifact)
    actual = artifact.get("content_hash")
    if actual != expected:
        artifact_id = artifact.get("artifact_id", "<unknown>")
        return [
            f"{artifact_id}：content_hash 不匹配"
            f"（存储值 {actual!r}，期望值 {expected!r}）"
        ]
    return []


def validate_transition(current: str, target: str) -> list[str]:
    if current not in TRANSITIONS:
        return [f"未知的当前状态：{current!r}"]
    if target not in STATUSES:
        return [f"未知的目标状态：{target!r}"]
    if target not in TRANSITIONS[current]:
        return [f"非法状态迁移：{current} -> {target}"]
    return []


def transition_artifact(
    artifact: dict,
    target: str,
    quality_status: str | None = None,
) -> dict:
    current = str(artifact.get("status"))
    errors = validate_transition(current, target)
    if errors:
        raise ValueError("; ".join(errors))

    result = copy.deepcopy(artifact)
    if target == "validating":
        schema_errors = validate_artifact(
            result,
            schema_for_artifact(result.get("artifact_type", ""), SCHEMAS_DIR),
            SCHEMAS_DIR,
        )
        if schema_errors:
            raise ValueError(
                "产物未通过 schema 校验：" + "; ".join(schema_errors)
            )
        seal_artifact(result)

    if target in {"review_pending", "approved", "published"}:
        hash_errors = verify_content_hash(result)
        if hash_errors:
            raise ValueError("; ".join(hash_errors))

    if target == "approved":
        quality = quality_status or result.get("quality_status")
        if quality != "passed":
            raise ValueError(
                "批准要求 quality_status 为 'passed'，"
                f"实际为 {quality!r}"
            )
        result["quality_status"] = "passed"
    elif quality_status is not None:
        result["quality_status"] = quality_status

    result["status"] = target
    return result


def _gate_for_run(run: dict) -> str:
    return "C-G4" if run.get("dag") == "change" else "G5"


def _approval_gate_for_run(run: dict) -> str:
    return "C-G4" if run.get("dag") == "change" else "G4"


def _gate_passed(run_dir: Path, run: dict, gate: str | None = None) -> bool:
    gate = gate or _gate_for_run(run)
    recorded = (run.get("gates") or {}).get(gate)
    if recorded == "pass":
        return True
    path = run_dir / "gates" / f"{gate}.json"
    if not path.exists():
        return False
    return load_json(path).get("status") == "pass"


def _review_evidence_errors(
    run_dir: Path, run: dict, artifact_id: str | None = None
) -> list[str]:
    """批准前要求评审/回归证据通过。"""
    artifacts_dir = Path(run_dir) / "artifacts"
    errors: list[str] = []
    change_run = run.get("dag") == "change"
    expected_type = "regression_report" if change_run else "review_report"
    reports: list[tuple[Path, dict]] = []

    for path in sorted(artifacts_dir.glob("*.json")):
        try:
            data = load_json(path)
        except (OSError, ValueError):
            continue
        if data.get("artifact_type") == expected_type:
            reports.append((path, data))

    if not change_run and artifact_id:
        targeted = [
            (path, data)
            for path, data in reports
            if artifact_id in (data.get("target_artifacts") or [])
        ]
        if targeted:
            reports = targeted

    for path, data in reports:
        if data.get("verdict") != "pass":
            errors.append(
                f"{path.name}：结论为 {data.get('verdict')!r}，不是 'pass'"
            )
        if change_run:
            if data.get("review_status") != "COMPLETE":
                errors.append(f"{path.name}：review_status 不是 COMPLETE")
            if not data.get("unaffected_assets_verified"):
                errors.append(
                    f"{path.name}：未验证未受影响资产保持不变"
                )
            if data.get("regressions"):
                errors.append(f"{path.name}：存在回归项")
        else:
            if data.get("review_status") != "complete":
                errors.append(f"{path.name}：review_status 不是 complete")
            if data.get("blockers"):
                errors.append(f"{path.name}：存在阻塞项")

    if not reports:
        labels = {"review_report": "评审报告", "regression_report": "回归报告"}
        label = labels.get(expected_type, expected_type)
        errors.append(f"批准缺少{label}")
    return errors


def _update_ledger(run: dict, artifact: dict, relative_path: str) -> None:
    entry = {
        "artifact_id": artifact.get("artifact_id"),
        "path": relative_path,
        "version": artifact.get("version"),
        "status": artifact.get("status"),
        "content_hash": artifact.get("content_hash"),
        "updated_at": utc_now(),
    }
    ledger = [
        item
        for item in run.setdefault("artifacts", [])
        if isinstance(item, dict)
        and item.get("artifact_id") != entry["artifact_id"]
        and item.get("path") != relative_path
    ]
    ledger.append(entry)
    run["artifacts"] = ledger
    _sign_ledger(run)


def _recover_lifecycle_locked(run_dir: Path) -> list[str]:
    """完成未决的产物/台账事务。调用方需持有锁。"""
    run_dir = Path(run_dir)
    tx_path = run_dir / TRANSACTION_FILE
    if not tx_path.exists():
        return []
    try:
        tx = load_json(tx_path)
    except (OSError, ValueError):
        tx_path.unlink(missing_ok=True)
        return []

    recovered: list[str] = []
    try:
        relative = str(tx.get("artifact_path", ""))
        artifact_path = (run_dir / relative).resolve()
        artifact_path.relative_to(run_dir.resolve())
        if artifact_path.is_file():
            data = load_json(artifact_path)
            if (
                data.get("artifact_id") == tx.get("artifact_id")
                and data.get("content_hash") == tx.get("content_hash")
            ):
                run = load_json(run_dir / "run.json")
                _update_ledger(run, data, relative)
                run["updated_at"] = utc_now()
                write_json_atomic(run_dir / "run.json", run)
                recovered.append(relative)
    except (OSError, ValueError):
        pass
    finally:
        tx_path.unlink(missing_ok=True)
    return recovered


def recover_lifecycle(run_dir: Path) -> list[str]:
    """在运行锁下恢复任何未决的生命周期事务。"""
    run_dir = Path(run_dir)
    with run_lock(run_dir):
        return _recover_lifecycle_locked(run_dir)


def transition_artifact_in_run(
    run_dir: Path,
    artifact_path: Path,
    target: str,
    quality_status: str | None = None,
) -> dict:
    run_dir = Path(run_dir).resolve()
    artifact_path = Path(artifact_path).resolve()
    try:
        relative = artifact_path.relative_to(run_dir).as_posix()
    except ValueError as exc:
        raise ValueError(
            f"产物不在运行目录内：{artifact_path}"
        ) from exc
    if not artifact_path.is_file():
        raise FileNotFoundError(artifact_path)

    with run_lock(run_dir):
        _recover_lifecycle_locked(run_dir)
        run = load_json(run_dir / "run.json")
        artifact = load_json(artifact_path)

        if target == "approved" and not _gate_passed(
            run_dir, run, _approval_gate_for_run(run)
        ):
            raise ValueError(
                "无法批准：评审门禁 "
                f"{_approval_gate_for_run(run)} 尚未通过"
            )
        if target == "approved":
            review_errors = _review_evidence_errors(
                run_dir, run, artifact.get("artifact_id")
            )
            if review_errors:
                raise ValueError(
                    "无法批准：" + "; ".join(review_errors)
                )

        if target == "published" and not _gate_passed(run_dir, run):
            raise ValueError(
                f"无法发布：必需的门禁 {_gate_for_run(run)} 尚未通过"
            )

        updated = transition_artifact(artifact, target, quality_status)
        write_json_atomic(
            run_dir / TRANSACTION_FILE,
            {
                "artifact_path": relative,
                "artifact_id": updated.get("artifact_id"),
                "content_hash": updated.get("content_hash"),
            },
        )
        write_json_atomic(artifact_path, updated)
        _update_ledger(run, updated, relative)
        run["updated_at"] = utc_now()
        write_json_atomic(run_dir / "run.json", run)
        (run_dir / TRANSACTION_FILE).unlink(missing_ok=True)
        return updated


def verify_lifecycle(
    run_dir: Path,
    strict: bool = False,
    baseline_dir: Path | None = None,
) -> dict:
    run_dir = Path(run_dir)
    errors: list[str] = []
    checked = 0

    ledger: dict[str, dict] = {}
    run_path = run_dir / "run.json"
    if run_path.exists():
        run = load_json(run_path)
        errors.extend(_verify_ledger_signature(run))
        for item in run.get("artifacts", []) or []:
            if isinstance(item, dict) and item.get("artifact_id"):
                ledger[str(item["artifact_id"])] = item

    artifacts_dir = run_dir / "artifacts"
    if artifacts_dir.is_dir():
        for path in sorted(artifacts_dir.glob("*.json")):
            if path.name in ANCILLARY_FILES:
                continue
            try:
                data = load_json(path)
            except (OSError, ValueError):
                errors.append(f"{path.name}：JSON 无效")
                continue
            artifact_type = data.get("artifact_type")
            if not artifact_type:
                continue
            checked += 1
            status = data.get("status")
            if status not in STATUSES:
                errors.append(f"{path.name}：未知状态 {status!r}")
                continue
            if status != "draft" or strict:
                errors.extend(
                    f"{path.name}: {error}"
                    for error in verify_content_hash(data)
                )
            artifact_id = data.get("artifact_id")
            entry = ledger.get(str(artifact_id)) if artifact_id else None
            if status != "draft":
                if entry is None:
                    errors.append(
                        f"{path.name}：缺少生命周期记录：{artifact_id!r}"
                    )
                elif entry.get("content_hash") != data.get("content_hash"):
                    errors.append(
                        f"{path.name}：content_hash 与最近记录的生命周期值不一致"
                    )

    if baseline_dir is not None:
        baseline_root = Path(baseline_dir)
        manifest_path = baseline_root / "manifest.json"
        if not manifest_path.is_file():
            errors.append(
                f"缺少基线 manifest.json：{baseline_root}"
            )
        else:
            manifest = load_json(manifest_path)
            listed: set[str] = set()
            for entry in manifest.get("files", []) or []:
                if not isinstance(entry, dict) or not entry.get("path"):
                    continue
                relative = str(entry["path"])
                listed.add(relative)
                target = baseline_root / relative
                if not target.is_file():
                    errors.append(
                        f"基线 manifest 引用了缺失文件：{relative}"
                    )
                elif entry.get("sha256") != sha256_file(target):
                    errors.append(
                        f"基线 manifest 哈希不匹配：{relative}"
                    )
            for path in sorted(baseline_root.rglob("*")):
                if not path.is_file() or path.name == "manifest.json":
                    continue
                relative = path.relative_to(baseline_root).as_posix()
                if relative not in listed:
                    errors.append(f"基线包含未列出的文件：{relative}")

        baseline_artifacts = baseline_root / "artifacts"
        if baseline_artifacts.is_dir():
            for path in sorted(baseline_artifacts.glob("*.json")):
                try:
                    data = load_json(path)
                except (OSError, ValueError):
                    errors.append(f"基线 {path.name}：JSON 无效")
                    continue
                if not data.get("artifact_type"):
                    continue
                checked += 1
                errors.extend(
                    f"基线 {path.name}：{error}"
                    for error in verify_content_hash(data)
                )

    return {
        "status": "pass" if not errors else "fail",
        "checked": checked,
        "errors": errors,
    }
