"""ATD 确定性工具平面的命令行接口。"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

import yaml

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.atd.artifacts import load_run_artifacts
from tools.atd.audit import append_event
from tools.atd.baseline import compare_baselines, publish_baseline
from tools.atd.change_plan import build_change_plan
from tools.atd.change_set import build_change_set, build_change_set_from_cases
from tools.atd.common import (
    load_json,
    sha256_text,
    utc_now,
    write_json_atomic,
    write_text_atomic,
)
from tools.atd.coverage import (
    _source_artifact_hashes,
    build_ledger,
    collect_exclusions,
    derive_obligations,
    load_catalog as load_coverage_catalog,
    load_coverage_context,
    merge_reviewer_obligations,
    merge_risk_obligations,
    sanitize_review_input,
)
from tools.atd.doc_diff import build_document_diff_ir
from tools.atd.documents import build_document_ir, build_interface_ir, extract_text
from tools.atd.evaluate import evaluate_run
from tools.atd.events import EVENT_KINDS, emit_event
from tools.atd.gate import check_gate
from tools.atd.impact import build_impact_ir
from tools.atd.incremental_merge import merge_incremental_cases
from tools.atd.init_run import init_run
from tools.atd.lifecycle import (
    LEDGER_KEY_ENV,
    STATUSES,
    recover_lifecycle,
    seal_artifact,
    transition_artifact_in_run,
    verify_lifecycle,
)
from tools.atd.merge import merge_case_irs
from tools.atd.methods import build_method_selection, load_catalog
from tools.atd.migrate import migrate_run
from tools.atd.model_output import validate_model_output
from tools.atd.modules import build_module_plan, group_test_points
from tools.atd.progress import update_module
from tools.atd.redaction import (
    load_patterns,
    patterns_from_env,
    redact_text,
)
from tools.atd.render import render_document
from tools.atd.regression import verify_unaffected
from tools.atd.rules import (
    SCOPES,
    check_rule_compliance,
    load_rule_layers,
    resolve_rule_conflicts,
    select_rules_layered,
    validate_rules,
)
from tools.atd.run_state import record_gate, update_phase
from tools.atd.card import build_run_card, load_console_info, render_run_card
from tools.atd.scheduler import build_plan, load_dag
from tools.atd.security import allowed_roots, check_path, enforce_args
from tools.atd.status import build_run_status
from tools.atd.traceability import build_traceability
from tools.atd.validate import schema_for_artifact, validate_artifact
from tools.atd.waiver import collect_waivers, create_waiver, verify_waiver

ROOT = Path(__file__).resolve().parents[2]
SCHEMAS_DIR = ROOT / "schemas"


def _load_artifacts(run_dir: Path) -> dict[str, dict]:
    return load_run_artifacts(run_dir)


def _coverage_source_artifacts(artifacts: dict[str, dict]) -> dict[str, dict]:
    """覆盖义务只从来源 IR 生成，不复用旧的覆盖台账/处置/豁免产物。

    测试点/用例是可重新计算的证据，不是义务来源；把它们的 hash 记入
    ``source_artifact_hashes`` 会让每次证据更新都误报 ``stale``。
    """
    evidence_types = {"test_point_ir", "test_case_ir"}
    return {
        key: value
        for key, value in artifacts.items()
        if not key.startswith("coverage_")
        and not key.startswith("review")
        and key not in evidence_types
    }


def _build_coverage_artifact(
    run: dict,
    ledger: dict,
    existing: object,
    generated_at: str,
) -> dict:
    envelope = existing if isinstance(existing, dict) else {}
    run_id = str(run.get("run_id") or "RUN")
    artifact = dict(ledger)
    artifact.update(
        {
            "artifact_id": envelope.get("artifact_id") or f"COB-IR-{run_id}",
            "artifact_type": "coverage_obligation_ir",
            "schema_version": "1.0",
            "project_id": str(run.get("project_id") or "UNKNOWN"),
            "task_id": str(run.get("task_id") or run_id),
            "source_refs": envelope.get("source_refs")
            or [
                {
                    "document": "coverage-catalog",
                    "version": str(ledger.get("catalog_version") or "unknown"),
                }
            ],
            "created_by": envelope.get("created_by") or "atd-tool-plane",
            "created_at": envelope.get("created_at") or generated_at,
            "version": envelope.get("version") or 1,
            "status": envelope.get("status") or "draft",
            "quality_status": envelope.get("quality_status") or "pending",
            "lineage": envelope.get("lineage") or [],
            "supersedes": envelope.get("supersedes"),
        }
    )
    seal_artifact(artifact)
    return artifact


def _cmd_derive_obligations(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    artifacts = _load_artifacts(run_dir)
    source_artifacts = _coverage_source_artifacts(artifacts)
    catalog_path = (
        Path(args.catalog)
        if args.catalog
        else ROOT / "coverage" / "catalog.yaml"
    )
    try:
        catalog = load_coverage_catalog(catalog_path)
    except (OSError, ValueError, yaml.YAMLError) as exc:
        print(f"derive-obligations：{exc}", file=sys.stderr)
        return 1

    obligations = derive_obligations(source_artifacts, catalog)
    generated_at = _run_created_at(run_dir)
    ledger = build_ledger(
        obligations,
        source_artifacts,
        catalog_version=str(catalog.get("catalog_version") or "unknown"),
        generated_at=generated_at,
        exclusions=collect_exclusions(source_artifacts),
    )
    existing = artifacts.get("coverage_obligation_ir")
    artifact = _build_coverage_artifact(
        _load_run_json(run_dir), ledger, existing, generated_at
    )
    output = (
        Path(args.out)
        if args.out
        else run_dir / "artifacts" / "coverage-obligation-ir.json"
    )
    write_json_atomic(output, artifact)
    print(json.dumps(artifact["summary"], ensure_ascii=False, indent=2))
    return 0


def _cmd_revalidate_coverage(args: argparse.Namespace) -> int:
    """变更流水线的覆盖义务重验证：必要时从基线引入台账，然后重新调和。"""
    run_dir = Path(args.run_dir)
    artifacts = _load_artifacts(run_dir)
    if not isinstance(artifacts.get("coverage_obligation_ir"), dict):
        baseline_dir = Path(args.baseline_dir) if args.baseline_dir else None
        source = (
            baseline_dir / "artifacts" / "coverage-obligation-ir.json"
            if baseline_dir is not None
            else None
        )
        if source is not None and source.is_file():
            data = load_json(source)
            write_json_atomic(
                run_dir / "artifacts" / "coverage-obligation-ir.json", data
            )
            print(f"已从基线引入覆盖义务台账：{source}", file=sys.stderr)
        else:
            print(
                "revalidate-coverage：变更运行没有覆盖义务台账，"
                "且基线未提供 coverage-obligation-ir.json",
                file=sys.stderr,
            )
            return 1
    return _cmd_check_coverage(
        argparse.Namespace(
            run_dir=str(run_dir),
            json=getattr(args, "json", False),
            catalog=getattr(args, "catalog", None),
            allow_uncovered=getattr(args, "allow_uncovered", False),
        )
    )


def _cmd_merge_risk_obligations(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    artifacts = _load_artifacts(run_dir)
    existing = artifacts.get("coverage_obligation_ir")
    if not isinstance(existing, dict):
        print(
            "merge-risk-obligations：未找到覆盖义务台账；"
            "请先运行 derive-obligations",
            file=sys.stderr,
        )
        return 1
    catalog_path = (
        Path(args.catalog)
        if args.catalog
        else ROOT / "coverage" / "catalog.yaml"
    )
    try:
        catalog = load_coverage_catalog(catalog_path)
    except (OSError, ValueError, yaml.YAMLError) as exc:
        print(f"merge-risk-obligations：{exc}", file=sys.stderr)
        return 1

    merged, stats = merge_risk_obligations(existing, artifacts, catalog)
    artifact = _build_coverage_artifact(
        _load_run_json(run_dir), merged, existing, _run_created_at(run_dir)
    )
    write_json_atomic(
        run_dir / "artifacts" / "coverage-obligation-ir.json", artifact
    )
    append_event(
        run_dir,
        {
            "event": "risk_obligations_merged",
            "phase": "A7.5",
            "added": stats["added"],
            "raised": len(stats["raised"]),
            "total": stats["total"],
        },
    )
    print(
        json.dumps(
            {
                "added": stats["added"],
                "raised": stats["raised"],
                "total": stats["total"],
                "summary": artifact.get("summary", {}),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


def _cmd_check_coverage(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    artifacts = _load_artifacts(run_dir)
    existing = artifacts.get("coverage_obligation_ir")
    if not isinstance(existing, dict):
        print(
            "check-coverage：未找到覆盖义务台账；请先运行 derive-obligations",
            file=sys.stderr,
        )
        return 1

    # 豁免必须在工具平面验签后应用；缺少密钥时 fail closed，不能把
    # 原始 waiver 产物当成生效状态。
    key = os.environ.get(LEDGER_KEY_ENV)
    raw_waivers = collect_waivers(artifacts)
    if raw_waivers and not key:
        print(
            f"check-coverage：存在豁免但未设置 {LEDGER_KEY_ENV}，"
            "无法验证签名",
            file=sys.stderr,
        )
        return 1
    verified_waivers: list[dict] = []
    for index, row in enumerate(raw_waivers):
        label = str(
            row.get("waiver_id")
            or row.get("obligation_id")
            or f"<waiver-{index}>"
        )
        errors = verify_waiver(row, existing, key=key)
        if errors:
            print(
                f"check-coverage：{label} 豁免校验失败："
                + "；".join(errors),
                file=sys.stderr,
            )
            return 1
        verified_waivers.append(row)

    # 来源 hash 只比较派生时记录过的来源产物：既排除 coverage_* 台账/处置/
    # 豁免，也排除后来才出现的测试点/用例产物；否则台账自身或证据产物
    # 每次都会造成假 stale。
    source_artifacts = _coverage_source_artifacts(artifacts)
    recorded = existing.get("source_artifact_hashes")
    if isinstance(recorded, dict) and recorded:
        source_artifacts = {
            key: value
            for key, value in source_artifacts.items()
            if key in recorded
        }
    source_hashes = _source_artifact_hashes(source_artifacts)
    context = load_coverage_context(
        artifacts,
        verified_waivers=verified_waivers,
        source_hashes=source_hashes,
    )
    artifact = _build_coverage_artifact(
        _load_run_json(run_dir),
        context["ledger"],
        existing,
        _run_created_at(run_dir),
    )
    write_json_atomic(
        run_dir / "artifacts" / "coverage-obligation-ir.json", artifact
    )

    summary = artifact["summary"]
    metrics = context["metrics"]
    if args.json:
        print(
            json.dumps(
                {
                    "summary": summary,
                    "metrics": metrics,
                    "gaps": context["gaps"],
                },
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        print(
            "覆盖义务："
            f"总数 {summary['total']}，"
            f"已覆盖 {summary['covered']}，"
            f"点级覆盖 {summary['point_covered']}，"
            f"待确认 {summary['pending']}，"
            f"N/A {summary['not_applicable']}，"
            f"豁免 {summary['waived']}，"
            f"未覆盖 {summary['uncovered']}，"
            f"失效 {summary['stale']}"
        )
        print(
            "覆盖指标："
            f"L2 点级 {metrics['point_obligation_coverage']:.1%}，"
            f"用例证据 {metrics['obligation_evidence_coverage']:.1%}，"
            "处置完整度 "
            f"{metrics['obligation_disposition_completeness']:.1%}，"
            f"L3 风险加权 {metrics['risk_coverage_weighted']:.1%}，"
            f"L4 组合 {metrics['tuple_coverage']:.1%}"
        )
        print(f"覆盖缺口：{len(context['gaps'])} 条")

    blocking = summary.get("stale", 0)
    if not getattr(args, "allow_uncovered", False):
        blocking += summary.get("uncovered", 0)
    elif blocking:
        print(
            "check-coverage：预设计模式（--allow-uncovered）下 "
            f"{summary.get('uncovered', 0)} 条未覆盖义务按预期保留",
            file=sys.stderr,
        )
    return 1 if blocking else 0


def _waiver_requests(data: object) -> list[dict]:
    """归一化 approve-waiver 输入：单条请求或 requests/waivers 列表。"""
    if isinstance(data, list):
        return [item for item in data if isinstance(item, dict)]
    if not isinstance(data, dict):
        raise ValueError("豁免输入必须是对象或对象列表")
    for key in ("requests", "waivers"):
        if isinstance(data.get(key), list):
            return [item for item in data[key] if isinstance(item, dict)]
    if isinstance(data.get("waiver"), dict):
        return [data["waiver"]]
    if data.get("obligation_id"):
        return [data]
    raise ValueError("豁免输入缺少 obligation_id 或 requests/waivers 列表")


def _cmd_approve_waiver(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    # 密钥只能来自操作员进程环境；代理环境不得注入，也不接受任何代理参数。
    key = os.environ.get(LEDGER_KEY_ENV)
    if not key:
        print(
            f"approve-waiver：未设置 {LEDGER_KEY_ENV}，拒绝在代理环境生成豁免",
            file=sys.stderr,
        )
        return 1

    artifacts = _load_artifacts(run_dir)
    ledger = artifacts.get("coverage_obligation_ir")
    if not isinstance(ledger, dict):
        print(
            "approve-waiver：未找到覆盖义务台账；请先运行 derive-obligations",
            file=sys.stderr,
        )
        return 1
    try:
        requests = _waiver_requests(load_json(Path(args.input)))
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"approve-waiver：{exc}", file=sys.stderr)
        return 1

    now = utc_now()
    try:
        waivers = [
            create_waiver(request, ledger, key=key, now=now)
            for request in requests
        ]
    except ValueError as exc:
        print(f"approve-waiver：{exc}", file=sys.stderr)
        return 1
    if not waivers:
        print("approve-waiver：输入不含任何豁免请求", file=sys.stderr)
        return 1

    run = _load_run_json(run_dir)
    run_id = str(run.get("run_id") or "RUN")
    operator = (
        os.environ.get("USER")
        or os.environ.get("USERNAME")
        or "operator"
    )

    existing_artifact = artifacts.get("coverage_waiver")
    existing_waivers = (
        [
            row for row in existing_artifact.get("waivers", [])
            if isinstance(row, dict) and row.get("waiver_id")
        ]
        if isinstance(existing_artifact, dict)
        else []
    )
    new_ids = [waiver["waiver_id"] for waiver in waivers]
    if len(set(new_ids)) != len(new_ids):
        print("approve-waiver：请求中存在重复 waiver_id", file=sys.stderr)
        return 1
    existing_ids = {row["waiver_id"] for row in existing_waivers}
    duplicates = sorted(existing_ids & set(new_ids))
    if duplicates:
        print(
            f"approve-waiver：waiver_id 已存在，拒绝覆盖：{duplicates}",
            file=sys.stderr,
        )
        return 1
    combined = existing_waivers + waivers
    previous_version = 0
    if isinstance(existing_artifact, dict):
        candidate = existing_artifact.get("version")
        if isinstance(candidate, int) and not isinstance(candidate, bool):
            previous_version = candidate

    artifact = dict(existing_artifact) if isinstance(existing_artifact, dict) else {}
    artifact.update({
        "artifact_id": artifact.get("artifact_id") or f"COV-WVR-{run_id}",
        "artifact_type": "coverage_waiver",
        "schema_version": "1.0",
        "project_id": str(run.get("project_id") or "UNKNOWN"),
        "task_id": str(run.get("task_id") or run_id),
        "source_refs": [
            {
                "document": "coverage-waiver",
                "waiver_ids": [waiver["waiver_id"] for waiver in combined],
            }
        ],
        "created_by": artifact.get("created_by") or operator,
        "created_at": artifact.get("created_at") or now,
        "version": max(previous_version, 0) + 1,
        "status": artifact.get("status") or "draft",
        "quality_status": artifact.get("quality_status") or "pending",
        "lineage": artifact.get("lineage") or [],
        "supersedes": artifact.get("supersedes"),
        "waivers": combined,
    })
    seal_artifact(artifact)
    output = (
        Path(args.out)
        if args.out
        else run_dir / "artifacts" / "coverage-waiver.json"
    )
    write_json_atomic(output, artifact)
    append_event(
        run_dir,
        {
            "event": "waiver_approved",
            "phase": "operator",
            "waiver_ids": new_ids,
            "operator": operator,
            # v1 只以 OS 用户 + HMAC key ID 标识批准人；不接角色注册表。
            "identity_enforcement": "os_user_and_key_only",
            "role_registry_enforced": False,
        },
    )
    print(
        json.dumps(
            {
                "waivers": new_ids,
                "total": len(combined),
            },
            ensure_ascii=False,
        )
    )
    return 0


def _cmd_review_obligations(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    artifacts = _load_artifacts(run_dir)
    ledger = artifacts.get("coverage_obligation_ir")
    if not isinstance(ledger, dict):
        print(
            "review-obligations：未找到覆盖义务台账；请先运行 derive-obligations",
            file=sys.stderr,
        )
        return 1
    try:
        review_obligations = load_json(Path(args.input))
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"review-obligations：{exc}", file=sys.stderr)
        return 1
    if not isinstance(review_obligations.get("obligations"), list):
        print(
            "review-obligations：输入缺少 obligations 列表",
            file=sys.stderr,
        )
        return 1

    before = {
        str(row.get("obligation_id"))
        for row in ledger.get("obligations", []) or []
        if isinstance(row, dict) and row.get("obligation_id")
    }
    merged = merge_reviewer_obligations(ledger, review_obligations)
    after = {
        str(row.get("obligation_id"))
        for row in merged.get("obligations", []) or []
        if isinstance(row, dict) and row.get("obligation_id")
    }
    seal_artifact(merged)
    write_json_atomic(
        run_dir / "artifacts" / "coverage-obligation-ir.json", merged
    )
    run = _load_run_json(run_dir)
    merged_at = utc_now()
    review_artifact = dict(review_obligations)
    review_artifact.update({
        "artifact_id": review_artifact.get("artifact_id")
        or f"REV-OBL-{run.get('run_id') or 'RUN'}",
        "artifact_type": "review_obligations",
        "schema_version": review_artifact.get("schema_version") or "1.0",
        "project_id": review_artifact.get("project_id")
        or str(run.get("project_id") or "UNKNOWN"),
        "task_id": review_artifact.get("task_id")
        or str(run.get("task_id") or run.get("run_id") or "UNKNOWN"),
        "source_refs": review_artifact.get("source_refs")
        or [{"document": "review-obligations"}],
        "created_by": review_artifact.get("created_by") or "independent-reviewer",
        "created_at": review_artifact.get("created_at")
        or str(run.get("created_at") or merged_at),
        "version": review_artifact.get("version") or 1,
        "status": review_artifact.get("status") or "draft",
        "quality_status": review_artifact.get("quality_status") or "pending",
        "lineage": review_artifact.get("lineage") or [],
        "supersedes": review_artifact.get("supersedes"),
        "merged_at": merged_at,
        "merge_audit": "review_obligations_merged",
        "merged_obligation_count": len(after),
    })
    seal_artifact(review_artifact)
    write_json_atomic(
        run_dir / "artifacts" / "review-obligations.json", review_artifact
    )
    appended_event = append_event(
        run_dir,
        {
            "event": "review_obligations_merged",
            "phase": "A5.5",
            "reviewer_obligations": len(review_obligations["obligations"]),
            "added": len(after - before),
            "total": len(after),
        },
    )
    print(
        json.dumps(
            {
                "added": len(after - before),
                "total": len(after),
                "event": appended_event["event"],
            },
            ensure_ascii=False,
        )
    )
    return 0


def _cmd_sanitize_review_input(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    output_dir = (
        Path(args.out) if args.out else run_dir / "review-input"
    )
    catalog_path = (
        Path(args.catalog)
        if args.catalog
        else ROOT / "coverage" / "catalog.yaml"
    )
    try:
        manifest = sanitize_review_input(
            run_dir, output_dir, catalog_path
        )
    except (OSError, ValueError) as exc:
        print(f"sanitize-review-input：{exc}", file=sys.stderr)
        return 1

    run = _load_run_json(run_dir)
    run_id = str(run.get("run_id") or "RUN")
    artifact = {
        "artifact_id": f"REVIEW-INPUT-{run_id}",
        "artifact_type": "review_input_manifest",
        "schema_version": "1.0",
        "project_id": str(run.get("project_id") or "UNKNOWN"),
        "task_id": str(run.get("task_id") or run_id),
        "source_refs": [
            {"document": "review-input", "path": str(output_dir)}
        ],
        "created_by": "atd-tool-plane",
        "created_at": str(run.get("created_at") or "1970-01-01T00:00:00Z"),
        "version": 1,
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
        **manifest,
    }
    seal_artifact(artifact)
    write_json_atomic(
        run_dir / "artifacts" / "review-input-manifest.json", artifact
    )
    print(
        json.dumps(
            {
                "files": len(manifest["files"]),
                "excluded": len(manifest["excluded_files"]),
            },
            ensure_ascii=False,
        )
    )
    return 0


def _load_run_json(run_dir: Path) -> dict:
    run_path = run_dir / "run.json"
    return load_json(run_path) if run_path.exists() else {}


def _load_run_metadata(run_dir: Path) -> tuple[dict | None, str | None]:
    """为门禁/规则读取 run.json；缺失返回 None，损坏返回显式错误。"""
    run_path = Path(run_dir) / "run.json"
    if not run_path.exists():
        return None, None
    try:
        data = load_json(run_path)
    except (OSError, ValueError) as exc:
        return None, f"run.json：JSON 无效（{exc}）"
    if not isinstance(data, dict):
        # 合法 JSON 但不是对象：拒绝继续评估（fail closed）。
        return None, "run.json：顶层必须是对象"
    return data, None


def _artifacts_with_run_metadata(
    run_dir: Path,
) -> tuple[dict | None, str | None]:
    """加载产物并注入 run.json；run.json 损坏时拒绝继续评估。"""
    artifacts = _load_artifacts(run_dir)
    run, error = _load_run_metadata(run_dir)
    if error is not None:
        return None, error
    if run is not None:
        # 空对象也是“已声明无 profile”，仍需注入以表明 run.json 在场。
        artifacts["run"] = run
    return artifacts, None


def _run_created_at(run_dir: Path) -> str:
    created_at = _load_run_json(run_dir).get("created_at")
    if isinstance(created_at, str) and created_at:
        return created_at
    # 固定回退值保证重复生成得到字节稳定的台账与 waiver digest。
    return "1970-01-01T00:00:00Z"


def _cmd_init_run(args: argparse.Namespace) -> int:
    run_dir = init_run(
        root=Path(args.root),
        project_id=args.project,
        run_id=args.run_id,
        docs=[Path(doc) for doc in args.doc],
        dag=args.dag,
    )
    print(run_dir)
    return 0


def _cmd_validate(args: argparse.Namespace) -> int:
    errors: list[str] = []
    targets: list[tuple[Path, Path]] = []

    if args.artifact:
        try:
            data = load_json(Path(args.artifact))
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            print(f"{args.artifact}：JSON 无效（{exc}）", file=sys.stderr)
            return 1
        try:
            if args.schema:
                schema_path = Path(args.schema)
            else:
                schema_path = schema_for_artifact(
                    data.get("artifact_type", ""), SCHEMAS_DIR
                )
        except ValueError as exc:
            print(f"{args.artifact}：{exc}", file=sys.stderr)
            return 1
        targets.append((Path(args.artifact), schema_path))
    elif args.run_dir:
        run_dir = Path(args.run_dir)
        for path in sorted((run_dir / "artifacts").glob("*.json")):
            try:
                data = load_json(path)
            except (OSError, ValueError, json.JSONDecodeError) as exc:
                errors.append(f"{path}：JSON 无效（{exc}）")
                continue
            artifact_type = data.get("artifact_type")
            if not artifact_type:
                if path.name in {
                    "module-groups.json",
                    "module-plan.json",
                    "module-progress.json",
                    "change-plan.json",
                    "assembly-narrative.json",
                }:
                    continue
                errors.append(f"{path}：缺少 artifact_type")
                continue
            try:
                schema_path = schema_for_artifact(artifact_type, SCHEMAS_DIR)
            except ValueError as exc:
                errors.append(f"{path}：{exc}")
                continue
            targets.append((path, schema_path))
    else:
        print("validate 需要 --artifact 或 --run-dir", file=sys.stderr)
        return 2

    for path, schema_path in targets:
        try:
            data = load_json(path)
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            errors.append(f"{path}：JSON 无效（{exc}）")
            continue
        for error in validate_artifact(data, schema_path, SCHEMAS_DIR):
            errors.append(f"{path}：{error}")

    if errors:
        for error in errors:
            print(error)
        return 1
    print(f"已校验 {len(targets)} 个产物")
    return 0


def _cmd_build_traceability(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    artifacts = _load_artifacts(run_dir)
    result = build_traceability(artifacts)
    write_json_atomic(run_dir / "artifacts" / "traceability.json", result)
    coverage = result["coverage"]
    print(
        "可追溯性：需求 "
        f"{coverage['requirements']['covered']}/{coverage['requirements']['total']}，"
        "测试点 "
        f"{coverage['test_points']['covered']}/{coverage['test_points']['total']}"
    )
    return 0


def _cmd_check_gate(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    artifacts, run_error = _artifacts_with_run_metadata(run_dir)
    if run_error is not None:
        print(run_error, file=sys.stderr)
        return 1
    result = check_gate(args.gate, artifacts)
    write_json_atomic(run_dir / "gates" / f"{result['gate']}.json", result)
    record_gate(run_dir, result["gate"], result["status"])
    emit_event(
        run_dir, "gate_evaluated",
        phase=GATE_PHASES.get(result["gate"], result["gate"]),
        status=result["status"],
        message=f"{result['gate']} {result['status']}",
    )
    phase = GATE_PHASES.get(result["gate"])
    if phase:
        phase_status = "passed" if result["status"] == "pass" else "failed"
        update_phase(run_dir, phase, phase_status)
        emit_event(
            run_dir, "phase_finished",
            phase=phase,
            status=phase_status,
            message=f"{result['gate']} {result['status']}",
        )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "pass" else 1


def _cmd_emit_event(args: argparse.Namespace) -> int:
    record = emit_event(
        Path(args.run_dir), args.event, phase=args.phase,
        agent=args.agent, module=args.module, status=args.status,
        message=args.message, artifact=args.artifact,
    )
    print(json.dumps(record, ensure_ascii=False, indent=2))
    return 0


def _cmd_update_phase(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    run = update_phase(run_dir, args.phase, args.status)
    if args.status == "running":
        emit_event(run_dir, "phase_started", phase=args.phase, agent=args.agent)
    elif args.status in ("passed", "failed", "skipped"):
        emit_event(
            run_dir, "phase_finished",
            phase=args.phase, agent=args.agent, status=args.status,
        )
    print(json.dumps(run["phases"][args.phase], ensure_ascii=False, indent=2))
    return 0


def _cmd_update_module(args: argparse.Namespace) -> int:
    entry = update_module(
        Path(args.run_dir), args.phase, args.module, args.status, agent=args.agent
    )
    print(json.dumps(entry, ensure_ascii=False, indent=2))
    return 0


def _cmd_run_status(args: argparse.Namespace) -> int:
    status = build_run_status(Path(args.run_dir))
    if args.json:
        print(json.dumps(status, ensure_ascii=False, indent=2))
    else:
        phase = status["current_phase"] or "no active phase"
        progress = status["progress"]
        print(
            f"{status['run_id']}: {phase} · "
            f"modules {progress['finished_modules']}/{progress['total_modules']} · "
            f"pending {len(status['pending_decisions'])}"
        )
    return 0


def _cmd_run_card(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    card = build_run_card(run_dir, load_console_info(run_dir))
    if args.json:
        print(json.dumps(card, ensure_ascii=False, indent=2))
    else:
        print(render_run_card(card))
    return 0


def _cmd_render_doc(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    artifacts = _load_artifacts(run_dir)
    narrative_path = run_dir / "artifacts" / "assembly-narrative.json"
    narrative = load_json(narrative_path) if narrative_path.exists() else None
    document = render_document(artifacts, narrative)
    output = run_dir / "final" / "acceptance-test-design.md"
    write_text_atomic(output, document)
    print(output)
    return 0


GATE_PHASES = {
    "G1": "A1",
    "G2": "A3",
    "G3": "A5",
    "G4": "A8",
    "G5": "A9",
    "C-G4": "C6",
}


def _cmd_plan(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    run = load_json(run_dir / "run.json")
    completed = {
        phase
        for phase, info in run.get("phases", {}).items()
        if isinstance(info, dict) and info.get("status") in ("passed", "completed")
    }
    module_groups = None
    module_path = run_dir / "artifacts" / "module-groups.json"
    if module_path.exists():
        module_groups = load_json(module_path)
    dag = load_dag(ROOT / "orchestration" / "dag" / "first-design.yaml")
    plan = build_plan(
        dag,
        completed,
        max_parallel=args.max_parallel,
        module_groups=module_groups,
    )
    write_json_atomic(run_dir / "plan.json", plan)
    print(json.dumps(plan, ensure_ascii=False, indent=2))
    return 0


def _cmd_group_modules(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    artifacts = _load_artifacts(run_dir)
    artifact = artifacts.get("test_point_ir") or {}
    points = artifact.get("test_points", []) if isinstance(artifact, dict) else []
    groups = group_test_points(points)
    write_json_atomic(run_dir / "artifacts" / "module-groups.json", groups)
    write_json_atomic(
        run_dir / "artifacts" / "module-plan.json", build_module_plan(points)
    )
    print(json.dumps(groups, ensure_ascii=False, indent=2))
    return 0


def _cmd_merge_cases(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    run = load_json(run_dir / "run.json")
    cases_dir = run_dir / "artifacts" / "cases"
    if cases_dir.is_dir():
        files = sorted(cases_dir.glob("*.json"))
    else:
        canonical = run_dir / "artifacts" / "test-case-ir.json"
        files = [canonical] if canonical.exists() else []

    if not files:
        print("merge-cases：未找到用例产物", file=sys.stderr)
        return 1

    artifacts = []
    for path in files:
        try:
            data = load_json(path)
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            print(f"merge-cases：无效的 {path}：{exc}", file=sys.stderr)
            return 1
        schema_path = schema_for_artifact("test_case_ir", SCHEMAS_DIR)
        errors = validate_artifact(data, schema_path, SCHEMAS_DIR)
        if errors:
            print(f"merge-cases：无效的 {path}：", file=sys.stderr)
            for error in errors:
                print(f"  {error}", file=sys.stderr)
            return 1
        artifacts.append(data)

    merged, errors = merge_case_irs(artifacts)
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        return 1

    cases = merged["test_cases"]
    source_refs = []
    for case in cases:
        source_refs.extend(case.get("source_refs", []) or [])
    if not source_refs:
        source_refs = [{"document": "merged-case-artifacts"}]

    artifact = {
        "artifact_id": "TC-IR-MERGED",
        "artifact_type": "test_case_ir",
        "schema_version": "1.0",
        "project_id": run.get("project_id", "UNKNOWN"),
        "task_id": run.get("task_id", run.get("run_id", "UNKNOWN")),
        "source_refs": source_refs,
        "created_by": "atd-tool-plane",
        "created_at": utc_now(),
        "version": 1,
        "content_hash": sha256_text(
            json.dumps(merged, ensure_ascii=False, sort_keys=True)
        ),
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
        "test_cases": cases,
    }
    seal_artifact(artifact)
    write_json_atomic(run_dir / "artifacts" / "test-case-ir.json", artifact)
    print(f"已合并 {len(cases)} 个用例")
    return 0


def _cmd_change_set(args: argparse.Namespace) -> int:
    base = load_json(Path(args.base))
    candidate = load_json(Path(args.candidate))
    impact = load_json(Path(args.impact))
    result = build_change_set(
        base,
        candidate,
        impact,
        base_version=args.base_version,
        target_version=args.target_version,
    )

    if getattr(args, "run_dir", None):
        run_dir = Path(args.run_dir)
        run = load_json(run_dir / "run.json")
        change_set_id = f"CS-{run.get('run_id', 'RUN')}"
        artifact = {
            "artifact_id": change_set_id,
            "artifact_type": "change_set",
            "schema_version": "1.0",
            "project_id": run.get("project_id", "UNKNOWN"),
            "task_id": run.get("task_id", run.get("run_id", "UNKNOWN")),
            "source_refs": [{"document": "change-set"}],
            "created_by": "atd-tool-plane",
            "created_at": utc_now(),
            "version": 1,
            "content_hash": sha256_text(
                json.dumps(result, ensure_ascii=False, sort_keys=True)
            ),
            "status": "draft",
            "quality_status": "pending",
            "lineage": [],
            "supersedes": None,
            "change_set_id": change_set_id,
            "base_version": result["base_version"],
            "target_version": result["target_version"],
            "changes": result["changes"],
            "review_status": result["review_status"],
        }
        seal_artifact(artifact)
        write_json_atomic(Path(args.out), artifact)
        print(json.dumps(artifact, ensure_ascii=False, indent=2))
        return 0

    write_json_atomic(Path(args.out), result)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def _cmd_change_set_from_run(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    baseline_path = Path(args.baseline_dir) / "artifacts" / "test-case-ir.json"
    candidate_path = run_dir / "artifacts" / "test-case-ir.json"
    if not baseline_path.exists():
        print(
            f"change-set-from-run：找不到基线用例产物： {baseline_path}",
            file=sys.stderr,
        )
        return 1
    if not candidate_path.exists():
        print(
            "change-set-from-run：找不到合并后的用例产物；请先运行 merge-incremental",
            file=sys.stderr,
        )
        return 1

    baseline = load_json(baseline_path)
    candidate = load_json(candidate_path)
    impact = load_json(Path(args.impact))
    result = build_change_set_from_cases(
        baseline.get("test_cases", []) or [],
        candidate.get("test_cases", []) or [],
        impact,
        base_version=args.base_version,
        target_version=args.target_version,
    )

    run = load_json(run_dir / "run.json")
    change_set_id = f"CS-{run.get('run_id', 'RUN')}"
    artifact = {
        "artifact_id": change_set_id,
        "artifact_type": "change_set",
        "schema_version": "1.0",
        "project_id": run.get("project_id", "UNKNOWN"),
        "task_id": run.get("task_id", run.get("run_id", "UNKNOWN")),
        "source_refs": [{"document": "merged-case-ir"}],
        "created_by": "atd-tool-plane",
        "created_at": utc_now(),
        "version": 1,
        "content_hash": sha256_text(
            json.dumps(result, ensure_ascii=False, sort_keys=True)
        ),
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
        "change_set_id": change_set_id,
        "base_version": result["base_version"],
        "target_version": result["target_version"],
        "changes": result["changes"],
        "review_status": result["review_status"],
    }
    seal_artifact(artifact)
    write_json_atomic(Path(args.out), artifact)
    print(json.dumps(artifact, ensure_ascii=False, indent=2))
    return 0


def _cmd_change_plan(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    impact = load_json(Path(args.impact))
    artifacts = _load_artifacts(run_dir)
    plan = build_change_plan(impact, artifacts)
    write_json_atomic(Path(args.out), plan)
    print(json.dumps(plan, ensure_ascii=False, indent=2))
    return 0


def _cmd_merge_incremental(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    baseline_path = Path(args.baseline_dir) / "artifacts" / "test-case-ir.json"
    if not baseline_path.exists():
        print(
            f"merge-incremental：找不到基线用例产物： {baseline_path}",
            file=sys.stderr,
        )
        return 1

    baseline = load_json(baseline_path)
    baseline_cases = baseline.get("test_cases", [])
    if not isinstance(baseline_cases, list):
        baseline_cases = []

    changed: list[dict] = []
    incremental_dir = run_dir / "artifacts" / "incremental"
    if incremental_dir.is_dir():
        for path in sorted(incremental_dir.glob("*.json")):
            try:
                data = load_json(path)
            except (OSError, ValueError, json.JSONDecodeError) as exc:
                print(f"merge-incremental：无效的 {path}：{exc}", file=sys.stderr)
                return 1
            cases = data.get("test_cases", [])
            if isinstance(cases, list):
                changed.extend(cases)

    merged, errors = merge_incremental_cases(baseline_cases, changed)
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        return 1

    run = load_json(run_dir / "run.json")
    source_refs: list = []
    for case in merged:
        source_refs.extend(case.get("source_refs", []) or [])
    if not source_refs:
        source_refs = [{"document": "incremental-merge"}]

    base_version = baseline.get("version", 1)
    if not isinstance(base_version, int):
        base_version = 1
    base_artifact_id = baseline.get("artifact_id")
    lineage = list(baseline.get("lineage", []) or [])
    if base_artifact_id:
        lineage.append(base_artifact_id)

    artifact = {
        "artifact_id": "TC-IR-INCREMENTAL",
        "artifact_type": "test_case_ir",
        "schema_version": "1.0",
        "project_id": run.get("project_id", "UNKNOWN"),
        "task_id": run.get("task_id", run.get("run_id", "UNKNOWN")),
        "source_refs": source_refs,
        "created_by": "atd-tool-plane",
        "created_at": utc_now(),
        "version": base_version + 1,
        "content_hash": sha256_text(
            json.dumps({"test_cases": merged}, ensure_ascii=False, sort_keys=True)
        ),
        "status": "draft",
        "quality_status": "pending",
        "lineage": lineage,
        "supersedes": base_artifact_id,
        "test_cases": merged,
    }
    seal_artifact(artifact)
    write_json_atomic(run_dir / "artifacts" / "test-case-ir.json", artifact)
    print(f"已合并 {len(merged)} 个用例")
    return 0


def _cmd_publish_baseline(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    run_path = run_dir / "run.json"
    if not run_path.exists():
        print(
            "publish-baseline：缺少 run.json，无法校验必需的门禁",
            file=sys.stderr,
        )
        return 1
    run = load_json(run_path)
    gate = "C-G4" if run.get("dag") == "change" else "G5"
    try:
        result = publish_baseline(
            run_dir, Path(args.baseline_dir), required_gate=gate
        )
    except (FileExistsError, ValueError) as exc:
        print(f"publish-baseline：{exc}", file=sys.stderr)
        return 1
    print(result)
    return 0


def _cmd_compare_baseline(args: argparse.Namespace) -> int:
    result = compare_baselines(Path(args.old), Path(args.new))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def _cmd_doc_diff(args: argparse.Namespace) -> int:
    try:
        old_text, _, _ = extract_text(Path(args.old))
        new_text, _, _ = extract_text(Path(args.new))
    except (OSError, ValueError) as exc:
        print(f"doc-diff：{exc}", file=sys.stderr)
        return 1
    run = {}
    if args.run_dir:
        run = load_json(Path(args.run_dir) / "run.json")
    artifact = build_document_diff_ir(
        old_text,
        new_text,
        document_id=args.document_id,
        old_version=args.old_version,
        new_version=args.new_version,
        project_id=run.get("project_id", "UNKNOWN"),
        task_id=run.get("task_id", run.get("run_id", "UNKNOWN")),
        created_at=run.get("created_at", "1970-01-01T00:00:00Z"),
    )
    seal_artifact(artifact)
    write_json_atomic(Path(args.out), artifact)
    print(json.dumps(artifact, ensure_ascii=False, indent=2))
    return 0


def _cmd_impact(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    change_ir = load_json(Path(args.change))
    run_path = run_dir / "run.json"
    run = load_json(run_path) if run_path.exists() else {}
    traceability_path = run_dir / "artifacts" / "traceability.json"
    if traceability_path.exists():
        traceability = load_json(traceability_path)
    else:
        traceability = build_traceability(load_run_artifacts(run_dir))
    assets = load_run_artifacts(run_dir)
    artifact = build_impact_ir(
        change_ir,
        traceability,
        assets,
        project_id=run.get("project_id", "UNKNOWN"),
        task_id=run.get("task_id", run.get("run_id", "UNKNOWN")),
        created_at=run.get("created_at", "1970-01-01T00:00:00Z"),
    )
    seal_artifact(artifact)
    write_json_atomic(Path(args.out), artifact)
    print(json.dumps(artifact, ensure_ascii=False, indent=2))
    return 0


def _cmd_verify_regression(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    baseline_path = Path(args.baseline_dir) / "artifacts" / "test-case-ir.json"
    merged_path = run_dir / "artifacts" / "test-case-ir.json"
    if not baseline_path.exists() or not merged_path.exists():
        print(
            "verify-regression：需要基线用例产物和合并后的用例产物",
            file=sys.stderr,
        )
        return 1
    baseline = load_json(baseline_path)
    merged = load_json(merged_path)
    change_set = load_json(Path(args.change_set))
    result = verify_unaffected(
        baseline.get("test_cases", []) or [],
        merged.get("test_cases", []) or [],
        change_set,
    )
    run = load_json(run_dir / "run.json")
    artifact = {
        "artifact_id": "UAV-1",
        "artifact_type": "unaffected_verification",
        "schema_version": "1.0",
        "project_id": run.get("project_id", "UNKNOWN"),
        "task_id": run.get("task_id", run.get("run_id", "UNKNOWN")),
        "source_refs": [{"document": "baseline-case-ir"}],
        "created_by": "atd-tool-plane",
        "created_at": utc_now(),
        "version": 1,
        "content_hash": sha256_text(
            json.dumps(result, ensure_ascii=False, sort_keys=True)
        ),
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
        "verification_status": result["status"],
        "checked": result["checked"],
        "unexpected": result["unexpected"],
    }
    seal_artifact(artifact)
    write_json_atomic(Path(args.out), artifact)
    print(json.dumps(artifact, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "pass" else 1


def _cmd_select_methods(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    artifacts = _load_artifacts(run_dir)
    requirements = (
        artifacts.get("requirement_ir", {}).get("requirements", [])
        if isinstance(artifacts.get("requirement_ir"), dict)
        else []
    )
    experiences = (
        artifacts.get("experience_context", {}).get("experiences", [])
        if isinstance(artifacts.get("experience_context"), dict)
        else []
    )
    catalog_path = Path(args.catalog) if args.catalog else ROOT / "methods" / "catalog.json"
    catalog = load_catalog(catalog_path)
    run_path = run_dir / "run.json"
    run = load_json(run_path) if run_path.exists() else {}
    artifact = build_method_selection(
        requirements,
        catalog,
        has_history=bool(experiences),
        project_id=run.get("project_id", "UNKNOWN"),
        task_id=run.get("task_id", run.get("run_id", "UNKNOWN")),
        created_at=run.get("created_at", "1970-01-01T00:00:00Z"),
    )
    output = Path(args.out) if args.out else run_dir / "artifacts" / "method-selection.json"
    write_json_atomic(output, artifact)
    print(json.dumps(artifact, ensure_ascii=False, indent=2))
    return 0


def _write_conflict_report(path: str | None, conflicts: list[str]) -> None:
    if not path:
        return
    write_json_atomic(
        Path(path),
        {
            "status": "fail" if conflicts else "pass",
            "conflicts": conflicts,
        },
    )


def _cmd_select_rules(args: argparse.Namespace) -> int:
    rules, layer_errors = load_rule_layers(Path(args.rules_root))
    if layer_errors:
        for error in layer_errors:
            print(error, file=sys.stderr)
        _write_conflict_report(args.report, layer_errors)
        return 1
    errors = validate_rules(rules)
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        _write_conflict_report(args.report, errors)
        return 1
    effective, conflicts = resolve_rule_conflicts(rules)
    if conflicts:
        for conflict in conflicts:
            print(conflict, file=sys.stderr)
        _write_conflict_report(args.report, conflicts)
        return 1
    scopes = args.scope or list(SCOPES)
    facts = set(args.facts) if args.facts else None
    selected, _ = select_rules_layered(effective, scopes, facts)
    _write_conflict_report(args.report, [])
    if args.out:
        write_json_atomic(Path(args.out), selected)
    print(json.dumps(selected, ensure_ascii=False, indent=2))
    return 0


def _cmd_check_rules(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    rules, layer_errors = load_rule_layers(Path(args.rules_root))
    if layer_errors:
        for error in layer_errors:
            print(error, file=sys.stderr)
        return 1
    validation_errors = validate_rules(rules)
    if validation_errors:
        for error in validation_errors:
            print(error, file=sys.stderr)
        return 1
    effective, conflicts = resolve_rule_conflicts(rules)
    if conflicts:
        for conflict in conflicts:
            print(conflict, file=sys.stderr)
        write_json_atomic(
            run_dir / "gates" / "rule-conflicts.json",
            {"status": "fail", "conflicts": conflicts},
        )
        return 1
    scopes = args.scope or list(SCOPES)
    facts = set(args.facts) if args.facts else None
    selected, _ = select_rules_layered(effective, scopes, facts)
    artifacts, run_error = _artifacts_with_run_metadata(run_dir)
    if run_error is not None:
        print(run_error, file=sys.stderr)
        return 1
    errors: list[str] = []
    for rule in selected:
        errors.extend(check_rule_compliance(rule, artifacts))
    result = {
        "status": "pass" if not errors else "fail",
        "errors": errors,
    }
    write_json_atomic(run_dir / "gates" / "rules.json", result)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


def _cmd_parse_docs(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    run_path = run_dir / "run.json"
    run = load_json(run_path) if run_path.exists() else {}
    path = Path(args.doc)
    data_format = args.format
    if data_format == "auto":
        suffix = path.suffix.lower()
        if suffix in (".yaml", ".yml", ".json"):
            text = path.read_text(encoding="utf-8")
            data_format = "openapi" if "openapi" in text.lower() else "text"
        elif suffix == ".md":
            data_format = "markdown"
        elif suffix in (".pdf", ".docx", ".xlsx"):
            data_format = suffix.lstrip(".")
        else:
            data_format = "text"

    redact_mode = "secrets" if args.redact == "auto" else args.redact
    try:
        redaction_patterns = (
            load_patterns(Path(args.redaction_patterns))
            if args.redaction_patterns
            else patterns_from_env()
        )
    except (OSError, ValueError) as exc:
        print(f"parse-docs：{exc}", file=sys.stderr)
        return 1
    try:
        if data_format == "openapi":
            artifact = build_interface_ir(
                path,
                args.document_id,
                args.version,
                project_id=run.get("project_id", "UNKNOWN"),
                task_id=run.get("task_id", run.get("run_id", "UNKNOWN")),
                created_at=run.get("created_at", "1970-01-01T00:00:00Z"),
                redact_mode=redact_mode,
                redact_patterns=redaction_patterns,
            )
            default_name = "interface-ir.json"
        else:
            artifact = build_document_ir(
                path,
                args.document_id,
                args.version,
                project_id=run.get("project_id", "UNKNOWN"),
                task_id=run.get("task_id", run.get("run_id", "UNKNOWN")),
                created_at=run.get("created_at", "1970-01-01T00:00:00Z"),
                redact_mode=redact_mode,
                redact_patterns=redaction_patterns,
            )
            default_name = "document-ir.json"
    except (OSError, ValueError) as exc:
        print(f"parse-docs：{exc}", file=sys.stderr)
        return 1

    if args.block_on_redactions and artifact.get("redactions"):
        print(
            json.dumps(
                {
                    "status": "blocked",
                    "reason": "检测到敏感值",
                    "redactions": artifact["redactions"],
                },
                ensure_ascii=False,
            ),
            file=sys.stderr,
        )
        return 1

    output = Path(args.out) if args.out else run_dir / "artifacts" / default_name
    write_json_atomic(output, artifact)
    print(json.dumps(artifact, ensure_ascii=False, indent=2))
    return 0


def _cmd_eval(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir)
    thresholds = load_json(Path(args.thresholds))
    result = evaluate_run(run_dir, thresholds)
    write_json_atomic(run_dir / "final" / "eval-report.json", result)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "pass" else 1


def _cmd_selftest(args: argparse.Namespace) -> int:
    print("ATD 工具平面状态正常")
    print(f"根目录：{ROOT}")
    print(f"schema 目录：{SCHEMAS_DIR}")
    print("运行测试：python3 -m unittest discover -s tools/atd/tests -t . -v")
    return 0


def _cmd_security_check(args: argparse.Namespace) -> int:
    errors = check_path(Path(args.path), "path")
    result = {
        "allowed": not errors,
        "path": str(Path(args.path).expanduser().resolve()),
        "roots": [str(root) for root in allowed_roots()],
        "errors": errors,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


def _cmd_redact(args: argparse.Namespace) -> int:
    text = Path(args.doc).read_text(encoding="utf-8")
    try:
        patterns = (
            load_patterns(Path(args.patterns))
            if args.patterns
            else patterns_from_env()
        )
    except (OSError, ValueError) as exc:
        print(f"redact: {exc}", file=sys.stderr)
        return 1
    redacted, findings = redact_text(text, args.mode, patterns)
    if args.block_on_redactions and findings:
        print(
            json.dumps(
                {
                    "status": "blocked",
                    "reason": "检测到敏感值",
                    "findings": findings,
                },
                ensure_ascii=False,
            ),
            file=sys.stderr,
        )
        return 1
    if args.out:
        write_text_atomic(Path(args.out), redacted)
    print(
        json.dumps(
            {
                "redacted": bool(findings),
                "findings": findings,
                "output": str(Path(args.out)) if args.out else None,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


def _cmd_transition_artifact(args: argparse.Namespace) -> int:
    try:
        artifact = transition_artifact_in_run(
            Path(args.run_dir),
            Path(args.artifact),
            args.to,
            quality_status=args.quality_status,
        )
    except (OSError, ValueError) as exc:
        print(f"transition-artifact：{exc}", file=sys.stderr)
        return 1
    print(json.dumps(artifact, ensure_ascii=False, indent=2))
    return 0


def _cmd_verify_lifecycle(args: argparse.Namespace) -> int:
    result = verify_lifecycle(
        Path(args.run_dir),
        strict=args.strict,
        baseline_dir=Path(args.baseline_dir) if args.baseline_dir else None,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "pass" else 1


def _cmd_validate_model_output(args: argparse.Namespace) -> int:
    result = validate_model_output(Path(args.file), args.artifact_type)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "pass" else 1


def _cmd_recover_lifecycle(args: argparse.Namespace) -> int:
    recovered = recover_lifecycle(Path(args.run_dir))
    print(
        json.dumps(
            {
                "run_dir": str(Path(args.run_dir)),
                "recovered": recovered,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


def _cmd_migrate_run(args: argparse.Namespace) -> int:
    result = migrate_run(Path(args.run_dir), apply=args.apply)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "pass" else 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="atd", description="ATD 确定性工具平面")
    subparsers = parser.add_subparsers(dest="command", required=True)

    init_parser = subparsers.add_parser("init-run", help="创建运行目录")
    init_parser.add_argument("--root", default=".atd")
    init_parser.add_argument("--project", required=True)
    init_parser.add_argument("--run-id")
    init_parser.add_argument("--doc", action="append", required=True)
    init_parser.add_argument(
        "--dag", choices=["first-design", "change"], default="first-design"
    )
    init_parser.set_defaults(func=_cmd_init_run)

    validate_parser = subparsers.add_parser("validate", help="校验产物")
    validate_parser.add_argument("--artifact")
    validate_parser.add_argument("--schema")
    validate_parser.add_argument("--run-dir")
    validate_parser.set_defaults(func=_cmd_validate)

    trace_parser = subparsers.add_parser(
        "build-traceability", help="构建可追溯性图"
    )
    trace_parser.add_argument("--run-dir", required=True)
    trace_parser.set_defaults(func=_cmd_build_traceability)

    gate_parser = subparsers.add_parser("check-gate", help="运行质量门禁")
    gate_parser.add_argument(
        "--gate",
        required=True,
        choices=["G1", "G2", "G3", "G4", "G5", "C-G1", "C-G4"],
    )
    gate_parser.add_argument("--run-dir", required=True)
    gate_parser.set_defaults(func=_cmd_check_gate)

    render_parser = subparsers.add_parser("render-doc", help="渲染设计文档")
    render_parser.add_argument("--run-dir", required=True)
    render_parser.set_defaults(func=_cmd_render_doc)

    derive_obligations_parser = subparsers.add_parser(
        "derive-obligations", help="从来源 IR 生成覆盖义务台账"
    )
    derive_obligations_parser.add_argument("--run-dir", required=True)
    derive_obligations_parser.add_argument("--catalog")
    derive_obligations_parser.add_argument("--out")
    derive_obligations_parser.set_defaults(func=_cmd_derive_obligations)

    merge_risk_parser = subparsers.add_parser(
        "merge-risk-obligations",
        help="A7 后合并 Risk IR，抬升风险层并补充高风险义务",
    )
    merge_risk_parser.add_argument("--run-dir", required=True)
    merge_risk_parser.add_argument("--catalog")
    merge_risk_parser.set_defaults(func=_cmd_merge_risk_obligations)

    check_coverage_parser = subparsers.add_parser(
        "check-coverage", help="调和覆盖义务并计算覆盖指标"
    )
    check_coverage_parser.add_argument("--run-dir", required=True)
    check_coverage_parser.add_argument("--json", action="store_true")
    check_coverage_parser.add_argument(
        "--allow-uncovered", "--pre-design", dest="allow_uncovered",
        action="store_true",
        help="预设计阶段：uncovered 不算失败，仅 stale 阻塞",
    )
    check_coverage_parser.set_defaults(func=_cmd_check_coverage)

    revalidate_parser = subparsers.add_parser(
        "revalidate-coverage",
        help="变更流水线：从基线引入台账后重验证覆盖义务",
    )
    revalidate_parser.add_argument("--run-dir", required=True)
    revalidate_parser.add_argument("--baseline-dir")
    revalidate_parser.add_argument("--json", action="store_true")
    revalidate_parser.add_argument(
        "--allow-uncovered", "--pre-design", dest="allow_uncovered",
        action="store_true",
        help="预设计阶段：uncovered 不算失败，仅 stale 阻塞",
    )
    revalidate_parser.set_defaults(func=_cmd_revalidate_coverage)

    approve_waiver_parser = subparsers.add_parser(
        "approve-waiver",
        help="在独立操作员进程签署覆盖豁免（需要 ATD_LEDGER_KEY）",
    )
    approve_waiver_parser.add_argument("--run-dir", required=True)
    approve_waiver_parser.add_argument("--input", required=True)
    approve_waiver_parser.add_argument("--out")
    approve_waiver_parser.set_defaults(func=_cmd_approve_waiver)

    review_obligations_parser = subparsers.add_parser(
        "review-obligations", help="把评审员独立推导的义务并入台账"
    )
    review_obligations_parser.add_argument("--run-dir", required=True)
    review_obligations_parser.add_argument("--input", required=True)
    review_obligations_parser.set_defaults(func=_cmd_review_obligations)

    sanitize_review_parser = subparsers.add_parser(
        "sanitize-review-input",
        help="生成独立评审的净化输入目录与清单",
    )
    sanitize_review_parser.add_argument("--run-dir", required=True)
    sanitize_review_parser.add_argument("--out")
    sanitize_review_parser.add_argument("--catalog")
    sanitize_review_parser.set_defaults(func=_cmd_sanitize_review_input)

    plan_parser = subparsers.add_parser("plan", help="计算下一批 DAG 任务")
    plan_parser.add_argument("--run-dir", required=True)
    plan_parser.add_argument("--max-parallel", type=int, default=4)
    plan_parser.set_defaults(func=_cmd_plan)

    update_phase_parser = subparsers.add_parser(
        "update-phase", help="记录阶段状态迁移"
    )
    update_phase_parser.add_argument("--run-dir", required=True)
    update_phase_parser.add_argument("--phase", required=True)
    update_phase_parser.add_argument(
        "--status",
        required=True,
        choices=["pending", "running", "passed", "failed", "skipped"],
    )
    update_phase_parser.add_argument("--agent")
    update_phase_parser.set_defaults(func=_cmd_update_phase)

    module_parser = subparsers.add_parser("update-module", help="记录模块进度")
    module_parser.add_argument("--run-dir", required=True)
    module_parser.add_argument("--phase", required=True)
    module_parser.add_argument("--module", required=True)
    module_parser.add_argument(
        "--status", required=True, choices=["running", "passed", "failed"]
    )
    module_parser.add_argument("--agent")
    module_parser.set_defaults(func=_cmd_update_module)

    emit_parser = subparsers.add_parser("emit-event", help="追加结构化进度事件")
    emit_parser.add_argument("--run-dir", required=True)
    emit_parser.add_argument("--event", required=True, choices=sorted(EVENT_KINDS))
    emit_parser.add_argument("--phase", required=True)
    emit_parser.add_argument("--agent")
    emit_parser.add_argument("--module")
    emit_parser.add_argument("--status")
    emit_parser.add_argument("--message")
    emit_parser.add_argument("--artifact")
    emit_parser.set_defaults(func=_cmd_emit_event)

    status_parser = subparsers.add_parser("run-status", help="输出运行进度摘要")
    status_parser.add_argument("--run-dir", required=True)
    status_parser.add_argument("--json", action="store_true")
    status_parser.set_defaults(func=_cmd_run_status)

    card_parser = subparsers.add_parser("run-card", help="输出对话进度卡")
    card_parser.add_argument("--run-dir", required=True)
    card_parser.add_argument("--json", action="store_true")
    card_parser.set_defaults(func=_cmd_run_card)

    group_parser = subparsers.add_parser(
        "group-modules", help="按模块对测试点分组"
    )
    group_parser.add_argument("--run-dir", required=True)
    group_parser.set_defaults(func=_cmd_group_modules)

    merge_parser = subparsers.add_parser(
        "merge-cases", help="合并各模块的用例产物"
    )
    merge_parser.add_argument("--run-dir", required=True)
    merge_parser.set_defaults(func=_cmd_merge_cases)

    change_set_parser = subparsers.add_parser(
        "change-set", help="根据基线/候选映射构建变更集"
    )
    change_set_parser.add_argument("--base", required=True)
    change_set_parser.add_argument("--candidate", required=True)
    change_set_parser.add_argument("--impact", required=True)
    change_set_parser.add_argument("--out", required=True)
    change_set_parser.add_argument("--run-dir")
    change_set_parser.add_argument("--base-version", default="V1")
    change_set_parser.add_argument("--target-version", default="V2")
    change_set_parser.set_defaults(func=_cmd_change_set)

    merge_incremental_parser = subparsers.add_parser(
        "merge-incremental", help="把基线用例与增量变更合并"
    )
    merge_incremental_parser.add_argument("--baseline-dir", required=True)
    merge_incremental_parser.add_argument("--run-dir", required=True)
    merge_incremental_parser.set_defaults(func=_cmd_merge_incremental)

    change_from_run_parser = subparsers.add_parser(
        "change-set-from-run",
        help="根据基线和合并后的用例构建变更集",
    )
    change_from_run_parser.add_argument("--baseline-dir", required=True)
    change_from_run_parser.add_argument("--run-dir", required=True)
    change_from_run_parser.add_argument("--impact", required=True)
    change_from_run_parser.add_argument("--out", required=True)
    change_from_run_parser.add_argument("--base-version", default="V1")
    change_from_run_parser.add_argument("--target-version", default="V2")
    change_from_run_parser.set_defaults(func=_cmd_change_set_from_run)

    change_plan_parser = subparsers.add_parser(
        "change-plan", help="把受影响资产按模块组织成工作项"
    )
    change_plan_parser.add_argument("--run-dir", required=True)
    change_plan_parser.add_argument("--impact", required=True)
    change_plan_parser.add_argument("--out", required=True)
    change_plan_parser.set_defaults(func=_cmd_change_plan)

    doc_diff_parser = subparsers.add_parser(
        "doc-diff", help="构建确定性文档差异 IR"
    )
    doc_diff_parser.add_argument("--old", required=True)
    doc_diff_parser.add_argument("--new", required=True)
    doc_diff_parser.add_argument("--out", required=True)
    doc_diff_parser.add_argument("--document-id", required=True)
    doc_diff_parser.add_argument("--old-version", required=True)
    doc_diff_parser.add_argument("--new-version", required=True)
    doc_diff_parser.add_argument("--run-dir")
    doc_diff_parser.set_defaults(func=_cmd_doc_diff)

    impact_parser = subparsers.add_parser(
        "impact", help="构建确定性影响 IR"
    )
    impact_parser.add_argument("--run-dir", required=True)
    impact_parser.add_argument("--change", required=True)
    impact_parser.add_argument("--out", required=True)
    impact_parser.set_defaults(func=_cmd_impact)

    verify_parser = subparsers.add_parser(
        "verify-regression", help="验证未受影响的用例保持不变"
    )
    verify_parser.add_argument("--baseline-dir", required=True)
    verify_parser.add_argument("--run-dir", required=True)
    verify_parser.add_argument("--change-set", required=True)
    verify_parser.add_argument("--out", required=True)
    verify_parser.set_defaults(func=_cmd_verify_regression)

    parse_docs_parser = subparsers.add_parser(
        "parse-docs", help="构建 Document IR 或 Interface IR"
    )
    parse_docs_parser.add_argument("--run-dir", required=True)
    parse_docs_parser.add_argument("--doc", required=True)
    parse_docs_parser.add_argument("--document-id", required=True)
    parse_docs_parser.add_argument("--version", required=True)
    parse_docs_parser.add_argument(
        "--format",
        choices=["auto", "markdown", "text", "openapi", "pdf", "docx", "xlsx"],
        default="auto",
    )
    parse_docs_parser.add_argument(
        "--redact",
        choices=["auto", "none", "secrets", "pii", "all"],
        default="auto",
        help="对解析文本中的敏感值脱敏（auto = secrets）",
    )
    parse_docs_parser.add_argument(
        "--redaction-patterns",
        help="包含额外脱敏模式的 YAML/JSON 文件",
    )
    parse_docs_parser.add_argument(
        "--block-on-redactions",
        action="store_true",
        help="发现敏感值时直接失败，不写出产物",
    )
    parse_docs_parser.add_argument("--out")
    parse_docs_parser.set_defaults(func=_cmd_parse_docs)

    select_rules_parser = subparsers.add_parser(
        "select-rules", help="选择适用规则"
    )
    select_rules_parser.add_argument("--rules-root", default="rules")
    select_rules_parser.add_argument("--scope", action="append")
    select_rules_parser.add_argument("--facts", action="append")
    select_rules_parser.add_argument("--report", help="写出结构化冲突报告")
    select_rules_parser.add_argument("--out")
    select_rules_parser.set_defaults(func=_cmd_select_rules)

    select_methods_parser = subparsers.add_parser(
        "select-methods", help="根据需求信号选择测试设计方法"
    )
    select_methods_parser.add_argument("--run-dir", required=True)
    select_methods_parser.add_argument("--catalog")
    select_methods_parser.add_argument("--out")
    select_methods_parser.set_defaults(func=_cmd_select_methods)

    check_rules_parser = subparsers.add_parser(
        "check-rules", help="运行可机器检查的规则校验"
    )
    check_rules_parser.add_argument("--run-dir", required=True)
    check_rules_parser.add_argument("--rules-root", default="rules")
    check_rules_parser.add_argument("--scope", action="append")
    check_rules_parser.add_argument("--facts", action="append")
    check_rules_parser.set_defaults(func=_cmd_check_rules)

    publish_parser = subparsers.add_parser(
        "publish-baseline", help="发布不可变基线"
    )
    publish_parser.add_argument("--run-dir", required=True)
    publish_parser.add_argument("--baseline-dir", required=True)
    publish_parser.set_defaults(func=_cmd_publish_baseline)

    compare_parser = subparsers.add_parser(
        "compare-baseline", help="比较两个基线"
    )
    compare_parser.add_argument("--old", required=True)
    compare_parser.add_argument("--new", required=True)
    compare_parser.set_defaults(func=_cmd_compare_baseline)

    eval_parser = subparsers.add_parser(
        "eval", help="按质量阈值评估运行结果"
    )
    eval_parser.add_argument("--run-dir", required=True)
    eval_parser.add_argument("--thresholds", required=True)
    eval_parser.set_defaults(func=_cmd_eval)

    security_parser = subparsers.add_parser(
        "security-check", help="检查路径是否在 ATD_ALLOWED_ROOTS 内"
    )
    security_parser.add_argument("--path", required=True)
    security_parser.set_defaults(func=_cmd_security_check)

    redact_parser = subparsers.add_parser(
        "redact", help="对文本文档中的 secrets 或 PII 脱敏"
    )
    redact_parser.add_argument("--doc", required=True)
    redact_parser.add_argument("--out")
    redact_parser.add_argument(
        "--mode", choices=["none", "secrets", "pii", "all"], default="secrets"
    )
    redact_parser.add_argument(
        "--patterns", help="包含额外脱敏模式的 YAML/JSON 文件"
    )
    redact_parser.add_argument(
        "--block-on-redactions",
        action="store_true",
        help="发现敏感值时直接失败，不写出输出",
    )
    redact_parser.set_defaults(func=_cmd_redact)

    transition_parser = subparsers.add_parser(
        "transition-artifact", help="执行一次合法的产物生命周期迁移"
    )
    transition_parser.add_argument("--run-dir", required=True)
    transition_parser.add_argument("--artifact", required=True)
    transition_parser.add_argument("--to", required=True, choices=list(STATUSES))
    transition_parser.add_argument(
        "--quality-status", choices=["pending", "passed", "failed"]
    )
    transition_parser.set_defaults(func=_cmd_transition_artifact)

    verify_lifecycle_parser = subparsers.add_parser(
        "verify-lifecycle", help="校验哈希、状态和不可变性"
    )
    verify_lifecycle_parser.add_argument("--run-dir", required=True)
    verify_lifecycle_parser.add_argument("--baseline-dir")
    verify_lifecycle_parser.add_argument("--strict", action="store_true")
    verify_lifecycle_parser.set_defaults(func=_cmd_verify_lifecycle)

    model_output_parser = subparsers.add_parser(
        "validate-model-output",
        help="把一份模型/代理 JSON 响应校验为草稿产物",
    )
    model_output_parser.add_argument("--file", required=True)
    model_output_parser.add_argument("--artifact-type")
    model_output_parser.set_defaults(func=_cmd_validate_model_output)

    recover_parser = subparsers.add_parser(
        "recover-lifecycle",
        help="在运行锁下完成未决的生命周期事务",
    )
    recover_parser.add_argument("--run-dir", required=True)
    recover_parser.set_defaults(func=_cmd_recover_lifecycle)

    migrate_parser = subparsers.add_parser(
        "migrate-run",
        help="封存旧式产物哈希，并补齐缺失的生命周期台账条目",
    )
    migrate_parser.add_argument("--run-dir", required=True)
    migrate_parser.add_argument("--apply", action="store_true")
    migrate_parser.set_defaults(func=_cmd_migrate_run)

    selftest_parser = subparsers.add_parser("selftest", help="打印工具平面状态")
    selftest_parser.set_defaults(func=_cmd_selftest)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    errors = enforce_args(args)
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        return 1
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
