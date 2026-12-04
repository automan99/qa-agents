"""质量门禁检查 G1–G5（M0 范围 + 覆盖义务治理）。"""
from __future__ import annotations

import os

from . import waiver as waiver_module
from .common import utc_now
from .coverage import (
    OBLIGATION_STATUSES,
    REVIEW_INPUT_EXCLUDED_TYPES,
    coverage_metrics,
    load_coverage_context,
    verify_evidence,
)
from .lifecycle import LEDGER_KEY_ENV, verify_content_hash
from .traceability import build_traceability


def _rows(artifacts: dict[str, dict], artifact_type: str, field: str) -> list[dict]:
    artifact = artifacts.get(artifact_type)
    if not isinstance(artifact, dict):
        return []
    rows = artifact.get(field, [])
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict)]


_HIGH_RISK = {"HIGH", "CRITICAL"}
_TERMINAL_STATUSES = {"covered", "not_applicable", "waived"}
_G3_HIGH_RISK_ALLOWED = {
    "point_covered",
    "covered",
    "pending",
    "not_applicable_proposed",
    "not_applicable",
    "waived",
}
_ISO_FIELDS = (
    "case_id",
    "objective",
    "preconditions",
    "test_data",
    "steps",
    "expected_results",
    "postconditions",
    "environment",
    "pass_fail_criteria",
    "priority",
    "requirement_ids",
    "source_refs",
)
_NINE_CRITERIA = (
    "correctness",
    "feasibility",
    "necessity",
    "understandability",
    "traceability",
    "consistency",
    "precision",
    "completeness",
    "conciseness",
)


def _non_empty(value: object) -> bool:
    if value is None:
        return False
    if isinstance(value, (str, list, dict, tuple, set)):
        return len(value) > 0
    return True


_RECOGNIZED_COVERAGE_PROFILES = frozenset({"legacy", "obligation-v1"})


def _coverage_profile(artifacts: dict) -> str | None:
    value = artifacts.get("coverage_profile")
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        profile = value.get("coverage_profile") or value.get("profile")
        if isinstance(profile, str):
            return profile
    for key in ("run", "run_manifest", "run_json", "run_metadata"):
        row = artifacts.get(key)
        if isinstance(row, dict) and isinstance(row.get("coverage_profile"), str):
            return row["coverage_profile"]
    return None


def _explicit_obligation_profile(artifacts: dict) -> bool:
    """``obligation-v1``（或未知非 legacy profile）必须执行 v2 检查。"""
    profile = _coverage_profile(artifacts)
    return profile is not None and profile != "legacy"


def _coverage_active(artifacts: dict) -> bool:
    """是否执行 v2 覆盖义务检查（fail closed）。

    显式 ``obligation-v1`` 或未知非 legacy profile 即使没有台账也激活
    检查，由门禁给出明确的“缺少 coverage-obligation-ir”阻塞，避免新运行
    在缺少台账时静默跳过全部 v2 门禁。显式 ``legacy`` 始终跳过。缺少
    profile 的合成夹具保持原行为：有台账且 schema 缺失/为 ``2.0`` 时激活；
    显式非 ``2.0`` 跳过。
    """
    profile = _coverage_profile(artifacts)
    if profile == "legacy":
        return False
    if profile == "obligation-v1":
        return True
    if profile is not None and profile not in _RECOGNIZED_COVERAGE_PROFILES:
        # 未知 profile 不按 legacy 放过；无论有无台账都按 v2 检查。
        return True
    ledger = artifacts.get("coverage_obligation_ir")
    if not isinstance(ledger, dict):
        return False
    test_case_ir = artifacts.get("test_case_ir")
    if isinstance(test_case_ir, dict):
        version = test_case_ir.get("schema_version")
        if version is not None:
            return str(version) == "2.0"
    return True


def _missing_ledger_blocker(artifacts: dict) -> str:
    profile = _coverage_profile(artifacts) or "unknown"
    return (
        "缺少覆盖义务台账 coverage-obligation-ir.json"
        f"（coverage_profile={profile}）；请先运行 derive-obligations"
    )


def _explicit_v2(artifacts: dict) -> bool:
    test_case_ir = artifacts.get("test_case_ir")
    return (
        isinstance(test_case_ir, dict)
        and str(test_case_ir.get("schema_version")) == "2.0"
    )


def _obligation_id(obligation: dict) -> str:
    return str(obligation.get("obligation_id") or "<unknown>")


def _status_counts(obligations: list[dict]) -> dict[str, int]:
    counts = {status: 0 for status in OBLIGATION_STATUSES}
    for obligation in obligations:
        status = obligation.get("status")
        if status in counts:
            counts[status] += 1
    return counts


def _case_evidence_index(artifacts: dict) -> dict[str, list[dict]]:
    index: dict[str, list[dict]] = {}
    for case in _rows(artifacts, "test_case_ir", "test_cases"):
        evidence = case.get("coverage_evidence")
        if not isinstance(evidence, list):
            continue
        for entry in evidence:
            if not isinstance(entry, dict):
                continue
            obligation_id = entry.get("obligation_id")
            if isinstance(obligation_id, str) and obligation_id:
                index.setdefault(obligation_id, []).append(entry)
    return index


def _dispositions(artifacts: dict) -> dict[str, dict]:
    return {
        str(row.get("obligation_id")): row
        for row in _rows(artifacts, "coverage_disposition_ir", "dispositions")
        if row.get("obligation_id")
    }


def _disposition_confirmed(disposition: dict | None) -> bool:
    if not isinstance(disposition, dict):
        return False
    for key in ("reviewer_confirmed", "confirmed", "approved"):
        if disposition.get(key) is True:
            return True
    for key in ("review_status", "reviewer_status", "status"):
        value = disposition.get(key)
        if isinstance(value, str) and value.strip().lower() in {
            "confirmed", "approved", "accepted", "complete", "done",
        }:
            return True
    for key in ("confirmed_by", "reviewed_by", "reviewer"):
        value = disposition.get(key)
        if isinstance(value, str) and value.strip():
            return True
    return False


def _waiver_rows(artifacts: dict) -> list[dict]:
    rows: list[dict] = []
    for key in ("coverage_waiver", "coverage_waiver_ir", "waiver", "waivers"):
        value = artifacts.get(key)
        if isinstance(value, dict):
            nested = value.get("waivers")
            if isinstance(nested, list):
                rows.extend(item for item in nested if isinstance(item, dict))
            elif value.get("obligation_id"):
                rows.append(value)
        elif isinstance(value, list):
            rows.extend(item for item in value if isinstance(item, dict))
    return rows


def _review_rows(artifacts: dict) -> list[dict]:
    rows: list[dict] = []
    for key in ("review_obligations", "review_obligation_ir"):
        rows.extend(_rows(artifacts, key, "obligations"))
    return rows


def _point_evidence_index(artifacts: dict) -> dict[str, list[dict]]:
    index: dict[str, list[dict]] = {}
    for point in _rows(artifacts, "test_point_ir", "test_points"):
        evidence = point.get("coverage_evidence")
        if not isinstance(evidence, list):
            continue
        for entry in evidence:
            if not isinstance(entry, dict):
                continue
            obligation_id = entry.get("obligation_id")
            if isinstance(obligation_id, str) and obligation_id:
                index.setdefault(obligation_id, []).append(entry)
    return index


def _sealed_ledger_blockers(ledger: dict) -> list[str]:
    return [
        f"台账封存校验失败：{error}"
        for error in verify_content_hash(ledger)
    ]


def _valid_release_signoff(value: object) -> bool:
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, dict):
        approved_by = value.get("approved_by")
        return isinstance(approved_by, str) and bool(approved_by.strip())
    return False


def _review_manifest_blockers(artifacts: dict) -> list[str]:
    """G4 必须消费净化清单，且清单不得泄漏设计侧产物。"""
    manifest = artifacts.get("review_input_manifest")
    if not isinstance(manifest, dict):
        return ["缺少评审输入净化清单 review-input-manifest.json"]
    blockers: list[str] = [
        f"评审输入清单封存校验失败：{error}"
        for error in verify_content_hash(manifest)
    ]
    excluded_types = set(REVIEW_INPUT_EXCLUDED_TYPES)
    allowed = manifest.get("allowed")
    if isinstance(allowed, list):
        leaked = sorted(
            str(item) for item in allowed if item in excluded_types
        )
        if leaked:
            blockers.append(
                f"评审输入清单允许列表包含禁止产物：{leaked}"
            )
    files = manifest.get("files")
    if not isinstance(files, list) or not files:
        blockers.append("评审输入清单缺少 files")
        return blockers
    for entry in files:
        if not isinstance(entry, dict):
            blockers.append("评审输入清单文件项不是对象")
            continue
        artifact_type = entry.get("artifact_type")
        if not isinstance(artifact_type, str) or not artifact_type.strip():
            blockers.append(
                "评审输入清单文件项缺少 artifact_type"
            )
            continue
        if artifact_type in excluded_types:
            blockers.append(
                f"评审输入清单包含禁止产物 {artifact_type}"
            )
        if not entry.get("path") or not entry.get("sha256"):
            blockers.append(
                "评审输入清单文件项缺少 path 或 sha256"
            )
    return blockers


def _review_obligations_blockers(artifacts: dict) -> list[str]:
    """G4 必须消费评审员独立义务结果，并记录合并审计。

    显式空结果也允许，但必须由工具记录 ``review_obligations_merged``。
    """
    artifact = artifacts.get("review_obligations")
    if not isinstance(artifact, dict):
        return ["缺少评审员独立义务产物 review-obligations.json"]
    blockers: list[str] = []
    if not isinstance(artifact.get("obligations"), list):
        blockers.append("review-obligations.json 缺少 obligations 列表")
    merged = (
        artifact.get("merged_at")
        or artifact.get("merge_audit") == "review_obligations_merged"
    )
    if not merged:
        blockers.append(
            "评审员义务未记录合并审计事件 review_obligations_merged"
        )
    return blockers


_V2_RULE_VALIDATIONS = (
    # QA-CASE-101..112（机器可检查项）
    "iso29119_fields_present",
    "objective_traceable",
    "precision_no_vague_terms",
    "expected_results_verifiable",
    "test_data_specific",
    "preconditions_sufficient",
    "environment_present",
    "postconditions_present",
    "pass_fail_criteria_present",
    "case_intent_unique",
    "nine_criteria_self_check",
    # QA-TRACE-103
    "coverage_evidence_source_refs",
    # QA-COV-112 / QA-COV-116
    "no_duplicate_obligation_disposition",
    "coverage_targets_declared",
    # QA-GOV-003 与豁免治理
    "schema_version_profile",
    "waiver_requires_residual_owner",
    "waiver_requires_compensating_verification",
    "critical_waiver_two_approvers",
    "waiver_not_expired",
    "waiver_digest_matches",
    "waiver_separation_of_duties",
)


def _v2_rule_blockers(artifacts: dict) -> list[str]:
    """在 G4 上执行 v2 QA-CASE/QA-COV/QA-GOV 机器可检查规则。

    直接调用规则分发表中的相关校验器，避免门禁与 `check-rules` 两套
    逻辑各自漂移。
    """
    from .rules import VALIDATORS

    errors: list[str] = []
    for validation in _V2_RULE_VALIDATIONS:
        validator = VALIDATORS.get(validation)
        if validator is None:
            errors.append(f"G4：未知规则校验器 {validation!r}")
            continue
        errors.extend(validator({"id": validation}, artifacts))
    return errors


def _verified_waivers(
    artifacts: dict,
    ledger: dict,
    blockers: list[str],
) -> tuple[list[dict], dict[str, dict]]:
    """只接受通过 waiver.verify_waiver 的豁免；失败项直接阻塞。"""
    key = os.environ.get(LEDGER_KEY_ENV)
    valid: list[dict] = []
    by_obligation: dict[str, dict] = {}
    for index, row in enumerate(_waiver_rows(artifacts)):
        label = str(
            row.get("waiver_id")
            or row.get("obligation_id")
            or f"<waiver-{index}>"
        )
        errors = waiver_module.verify_waiver(row, ledger, key=key)
        if errors:
            for error in errors:
                blockers.append(f"{label}：豁免校验失败：{error}")
            continue
        valid.append(row)
        obligation_id = str(row.get("obligation_id") or "")
        if obligation_id:
            by_obligation[obligation_id] = row
    return valid, by_obligation


def _source_hashes(artifacts: dict, recorded: dict) -> dict | None:
    from .coverage import _source_artifact_hashes

    selected = {
        key: value for key, value in artifacts.items() if key in recorded
    }
    return _source_artifact_hashes(selected) or None


def _point_target(strategy: object) -> float | None:
    if not isinstance(strategy, dict):
        return None
    targets = strategy.get("coverage_targets")
    if not isinstance(targets, dict):
        return None
    candidates = [
        targets.get("point_obligation_coverage_min"),
        targets.get("g3_point_obligation_coverage_min"),
    ]
    g3 = targets.get("g3")
    if isinstance(g3, dict):
        candidates.append(g3.get("point_obligation_coverage_min"))
    for candidate in candidates:
        if isinstance(candidate, (int, float)) and not isinstance(candidate, bool):
            return float(candidate)
    return None


def _v2_case_blockers(artifacts: dict, known_ids: set[str]) -> list[str]:
    blockers: list[str] = []
    for case in _rows(artifacts, "test_case_ir", "test_cases"):
        case_id = str(case.get("case_id") or "<unknown>")
        for field in _ISO_FIELDS:
            if not _non_empty(case.get(field)):
                blockers.append(f"{case_id}：v2 用例缺少 ISO 字段 {field}")
        self_check = case.get("quality_self_check")
        self_check = self_check if isinstance(self_check, dict) else {}
        for criterion in _NINE_CRITERIA:
            value = self_check.get(criterion)
            status = value.get("status") if isinstance(value, dict) else value
            if status != "pass":
                blockers.append(
                    f"{case_id}：九项自检未通过 {criterion}"
                )
        obligation_ids = [
            str(item) for item in (case.get("coverage_obligation_ids") or [])
            if isinstance(item, str) and item
        ]
        if not obligation_ids:
            blockers.append(f"{case_id}：缺少 coverage_obligation_ids")
        evidence_ids: set[str] = set()
        for entry in case.get("coverage_evidence") or []:
            if not isinstance(entry, dict):
                continue
            evidence_id = str(entry.get("obligation_id") or "")
            if evidence_id:
                evidence_ids.add(evidence_id)
            if evidence_id and evidence_id not in obligation_ids:
                blockers.append(
                    f"{case_id}：coverage_evidence 义务 {evidence_id} "
                    "未在 coverage_obligation_ids 中声明"
                )
        for obligation_id in obligation_ids:
            if obligation_id not in known_ids:
                blockers.append(f"{case_id}：引用未知义务 {obligation_id}")
            elif obligation_id not in evidence_ids:
                blockers.append(
                    f"{case_id}：义务 {obligation_id} 缺少 coverage_evidence"
                )
    return blockers


def _has_pending_info(artifacts: dict, requirement: dict) -> bool:
    """需求级或台账级的 pending_info 证据。"""
    for key in ("pending_info", "pending_items", "pending_questions"):
        if _non_empty(requirement.get(key)):
            return True
    requirement_id = str(requirement.get("id") or "")
    if not requirement_id:
        return False
    for obligation in _rows(artifacts, "coverage_obligation_ir", "obligations"):
        if obligation.get("status") != "pending":
            continue
        target = obligation.get("target")
        target = target if isinstance(target, dict) else {}
        target_ids = {str(target.get("id") or "")}
        target_ids.update(
            str(item) for item in target.get("requirement_ids") or []
            if isinstance(item, str)
        )
        if requirement_id in target_ids:
            return True
        question = str(obligation.get("question") or "")
        if requirement_id and requirement_id in question:
            return True
    return False


_STRUCTURED_FACT_KEYS = (
    "boundaries", "roles", "states", "data_constraints", "interfaces",
)


def _check_g1(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    requirement_artifact = artifacts.get("requirement_ir")
    if (
        not isinstance(requirement_artifact, dict)
        or not requirement_artifact.get("requirements")
    ):
        blockers.append("需求 IR 缺失或为空")
        return blockers, warnings

    requirements = _rows(artifacts, "requirement_ir", "requirements")
    for requirement in requirements:
        requirement_id = requirement.get("id", "<unknown>")
        if not requirement.get("source_refs"):
            blockers.append(f"{requirement_id}：缺少 source_refs")
        if (
            requirement.get("trust_level") == "ai_inference"
            and requirement.get("status") == "active"
        ):
            blockers.append(
                f"{requirement_id}：AI 推断不能作为已确认的活跃事实"
            )
        for ambiguity in requirement.get("ambiguities", []) or []:
            if not isinstance(ambiguity, dict):
                continue
            if (
                ambiguity.get("severity") == "high"
                and ambiguity.get("status", "open") == "open"
            ):
                blockers.append(
                    f"{requirement_id}：存在未解决的高严重级歧义 "
                    f"{ambiguity.get('id', '<unknown>')}"
                )

    # v2：P0/P1 必须有结构化事实，否则需要显式 pending_info。
    if _explicit_obligation_profile(artifacts):
        for requirement in requirements:
            if requirement.get("priority") not in {"P0", "P1"}:
                continue
            if requirement.get("status") != "active":
                continue
            if any(
                _non_empty(requirement.get(key))
                for key in _STRUCTURED_FACT_KEYS
            ):
                continue
            if _has_pending_info(artifacts, requirement):
                continue
            blockers.append(
                f"{requirement.get('id', '<unknown>')}：P0/P1 需求缺少"
                "边界/角色/状态/数据约束/接口事实，且没有 pending_info 义务"
            )

    for conflict in _rows(artifacts, "conflict_ir", "conflicts"):
        if conflict.get("status", "open") == "open":
            blockers.append(
                f"{conflict.get('id', '<unknown>')}：存在未解决的文档冲突"
            )

    quality = artifacts.get("requirement_quality_report")
    if isinstance(quality, dict):
        for item in quality.get("blocking_items", []) or []:
            blockers.append(f"需求质量：{item}")

    return blockers, warnings


def _check_g4(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    cases = _rows(artifacts, "test_case_ir", "test_cases")
    points = _rows(artifacts, "test_point_ir", "test_points")
    point_ids = {point.get("id") for point in points if point.get("id")}
    seen_cases: set[str] = set()

    if not cases:
        blockers.append("测试用例 IR 缺失或为空")

    for case in cases:
        case_id = case.get("case_id")
        if not case_id:
            blockers.append("存在缺少 case_id 的测试用例")
            continue
        if case_id in seen_cases:
            blockers.append(f"{case_id}：case_id 重复")
        seen_cases.add(case_id)
        if not case.get("expected_results"):
            blockers.append(f"{case_id}：缺少 expected_results")
        if not case.get("preconditions"):
            blockers.append(f"{case_id}：preconditions 为空")
        if not case.get("test_data"):
            blockers.append(f"{case_id}：test_data 为空")
        if not case.get("steps"):
            blockers.append(f"{case_id}：steps 为空")
        if not case.get("source_refs"):
            blockers.append(f"{case_id}：缺少 source_refs")
        if not case.get("test_point_ids"):
            blockers.append(f"{case_id}：缺少 test_point_ids")
        for point_id in case.get("test_point_ids", []) or []:
            if point_id not in point_ids:
                blockers.append(f"{case_id}：未知测试点 {point_id}")

    review = artifacts.get("review_report")
    if not isinstance(review, dict):
        blockers.append("缺少 G4 评审报告")
    else:
        if review.get("review_status") != "complete":
            blockers.append("评审报告未完成")
        if review.get("verdict") != "pass":
            blockers.append(
                f"评审结论为 {review.get('verdict')!r}，不是 'pass'"
            )
        if review.get("blockers"):
            blockers.append("评审报告包含阻塞项")
        score = review.get("score")
        if not isinstance(score, (int, float)) or score < 90:
            blockers.append("评审分数低于 90")
        for finding in review.get("findings", []) or []:
            if (
                isinstance(finding, dict)
                and finding.get("severity") == "critical"
            ):
                blockers.append(
                    f"严重评审发现：{finding.get('finding_id', '<unknown>')}"
                )

    traceability = build_traceability(artifacts)
    requirements = _rows(artifacts, "requirement_ir", "requirements")
    p0_ids = {
        requirement.get("id")
        for requirement in requirements
        if requirement.get("priority") == "P0" and requirement.get("id")
    }
    for requirement_id in sorted(p0_ids & set(traceability["uncovered_requirements"])):
        blockers.append(f"{requirement_id}：P0 需求没有测试点")

    for case_id in traceability["orphans"]["test_cases"]:
        warnings.append(f"{case_id}：孤儿测试用例（已被阻塞）")

    if _coverage_active(artifacts):
        ledger = artifacts.get("coverage_obligation_ir")
        if not isinstance(ledger, dict):
            blockers.append(_missing_ledger_blocker(artifacts))
        else:
            blockers.extend(_sealed_ledger_blockers(ledger))
        blockers.extend(_review_manifest_blockers(artifacts))
        blockers.extend(_review_obligations_blockers(artifacts))
        obligations = _rows(artifacts, "coverage_obligation_ir", "obligations")
        known_ids = {
            _obligation_id(obligation) for obligation in obligations
        }

        # 每条 covered 义务必须有通过 required_evidence 校验的用例证据。
        evidence_index = _case_evidence_index(artifacts)
        for obligation in obligations:
            if obligation.get("status") != "covered":
                continue
            obligation_id = _obligation_id(obligation)
            entries = evidence_index.get(obligation_id, [])
            if not entries or not any(
                verify_evidence(obligation, entry) for entry in entries
            ):
                blockers.append(
                    f"{obligation_id}：covered 义务缺少匹配的用例覆盖证据"
                )

        if isinstance(ledger, dict):
            valid_waivers, valid_by_obligation = _verified_waivers(
                artifacts, ledger, blockers
            )
        else:
            valid_waivers, valid_by_obligation = [], {}

        recorded_hashes = (
            ledger.get("source_artifact_hashes")
            if isinstance(ledger, dict)
            else None
        )
        source_hashes = (
            _source_hashes(artifacts, recorded_hashes)
            if isinstance(recorded_hashes, dict) and recorded_hashes
            else None
        )
        context = load_coverage_context(
            artifacts,
            verified_waivers=valid_waivers,
            source_hashes=source_hashes,
        )
        reconciled = context["obligations"]
        by_id = context["by_id"]
        dispositions = _dispositions(artifacts)

        for obligation in reconciled:
            obligation_id = _obligation_id(obligation)
            risk = str(obligation.get("risk_level") or "").upper()
            status = obligation.get("status")
            if status == "stale":
                blockers.append(
                    f"{obligation_id}：义务为 stale，需重新派生或重新验证"
                )
                continue
            if status == "uncovered":
                blockers.append(
                    f"{obligation_id}：义务仍未覆盖"
                )
                continue
            if status == "pending":
                if risk in _HIGH_RISK:
                    blockers.append(
                        f"{obligation_id}：{risk} 义务不得停留在 pending"
                    )
                else:
                    warnings.append(
                        f"{obligation_id}：{risk} 义务 pending，记录为残余风险"
                    )
            elif status == "point_covered":
                blockers.append(
                    f"{obligation_id}：{risk or 'UNKNOWN'} 义务只有点级覆盖，"
                    "缺少用例证据"
                )
            elif status in {"not_applicable", "not_applicable_proposed"}:
                disposition = dispositions.get(obligation_id)
                if risk in _HIGH_RISK:
                    if obligation_id not in valid_by_obligation:
                        blockers.append(
                            f"{obligation_id}：{risk} N/A 缺少经验证的人工豁免"
                        )
                elif not _disposition_confirmed(disposition):
                    blockers.append(
                        f"{obligation_id}：N/A 缺少评审员确认的处置理由"
                    )
            elif status == "waived":
                if obligation_id not in valid_by_obligation:
                    blockers.append(
                        f"{obligation_id}：waived 义务缺少经验证的豁免"
                    )

        # 豁免只能升级已声明的 N/A/pending 处置，不能替代处置。
        # covered/not_applicable 等终态优先于残留 waiver；LOW/MEDIUM 豁免
        # 不参与此检查。只在未闭环的 HIGH/CRITICAL 义务上阻塞。
        for obligation_id in sorted(valid_by_obligation):
            obligation = by_id.get(obligation_id)
            if obligation is None:
                continue
            risk = str(obligation.get("risk_level") or "").upper()
            if risk not in _HIGH_RISK:
                continue
            if obligation.get("status") not in {"pending", "uncovered"}:
                continue
            blockers.append(
                f"{obligation_id}：{risk} 豁免缺少先前 N/A/pending 处置，"
                "不能替代处置"
            )

        # 评审员第一遍义务必须全部合并并有终态处置。
        reviewer_seen: set[str] = set()
        for row in _review_rows(artifacts):
            obligation_id = str(row.get("obligation_id") or "<unknown>")
            if obligation_id in reviewer_seen:
                continue
            reviewer_seen.add(obligation_id)
            obligation = by_id.get(obligation_id)
            if obligation is None:
                blockers.append(
                    f"{obligation_id}：评审员义务未合并入台账"
                )
            elif obligation.get("status") not in _TERMINAL_STATUSES:
                blockers.append(
                    f"{obligation_id}：评审员义务未处置"
                    f"（status={obligation.get('status')!r}）"
                )
        for obligation in reconciled:
            if (
                obligation.get("origin") != "reviewer"
                and obligation.get("family") != "reviewer"
            ):
                continue
            if obligation.get("status") not in _TERMINAL_STATUSES:
                blockers.append(
                    f"{_obligation_id(obligation)}：评审员义务未处置"
                    f"（status={obligation.get('status')!r}）"
                )

        # 风险闭环：高风险风险必须关联已闭环义务。
        for risk in _rows(artifacts, "risk_ir", "risks"):
            risk_id = str(risk.get("id") or "<unknown>")
            obligation_ids = [
                str(item) for item in (risk.get("obligation_ids") or [])
                if isinstance(item, str) and item
            ]
            if not obligation_ids:
                blockers.append(f"{risk_id}：风险未关联覆盖义务")
                continue
            level = str(risk.get("level") or "").upper()
            if level not in _HIGH_RISK:
                continue
            for obligation_id in obligation_ids:
                obligation = by_id.get(obligation_id)
                if (
                    obligation is None
                    or obligation.get("status") not in _TERMINAL_STATUSES
                ):
                    blockers.append(
                        f"{risk_id}：{level} 风险义务 {obligation_id} 未闭环"
                    )

        review = artifacts.get("review_report")
        if isinstance(review, dict) and "coverage_review" not in review:
            blockers.append("G4 评审报告缺少 coverage_review 段")

        if _explicit_v2(artifacts):
            blockers.extend(_v2_case_blockers(artifacts, known_ids))
            blockers.extend(_v2_rule_blockers(artifacts))

    return blockers, warnings


def _check_g5(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    if not _rows(artifacts, "requirement_ir", "requirements"):
        blockers.append("需求 IR 缺失或为空")
    if not _rows(artifacts, "test_point_ir", "test_points"):
        blockers.append("测试点 IR 缺失或为空")
    if not _rows(artifacts, "test_case_ir", "test_cases"):
        blockers.append("测试用例 IR 缺失或为空")

    traceability = build_traceability(artifacts)
    for case_id in traceability["orphans"]["test_cases"]:
        blockers.append(f"{case_id}：孤儿测试用例")
    for point_id in traceability["orphans"]["test_points"]:
        blockers.append(f"{point_id}：孤儿测试点")

    requirements = _rows(artifacts, "requirement_ir", "requirements")
    p0_ids = {
        requirement.get("id")
        for requirement in requirements
        if requirement.get("priority") == "P0" and requirement.get("id")
    }
    for requirement_id in sorted(p0_ids & set(traceability["uncovered_requirements"])):
        blockers.append(f"{requirement_id}：未覆盖的 P0 需求")

    review = artifacts.get("review_report")
    if not isinstance(review, dict):
        blockers.append("缺少评审报告")
    else:
        if review.get("review_status") != "complete":
            blockers.append("评审报告未完成")
        if review.get("verdict") != "pass":
            blockers.append("评审结论不是 pass")
        if review.get("blockers"):
            blockers.append("评审报告包含阻塞项")
        score = review.get("score")
        if not isinstance(score, (int, float)) or score < 90:
            blockers.append("评审分数低于 90")

    if _coverage_active(artifacts):
        ledger = artifacts.get("coverage_obligation_ir")
        if not isinstance(ledger, dict):
            blockers.append(_missing_ledger_blocker(artifacts))
        else:
            blockers.extend(_sealed_ledger_blockers(ledger))
        key = os.environ.get(LEDGER_KEY_ENV)
        waiver_rows = _waiver_rows(artifacts)
        waiver_artifact = artifacts.get("coverage_waiver")
        artifact_signoff = (
            waiver_artifact.get("release_signoff")
            if isinstance(waiver_artifact, dict)
            else None
        )

        if waiver_rows and not key:
            blockers.append(
                f"存在豁免但未设置 {LEDGER_KEY_ENV}，发布进程必须提供密钥"
                "以验证签名"
            )

        verified_waivers: list[dict] = []
        for index, row in enumerate(waiver_rows):
            label = str(
                row.get("waiver_id")
                or row.get("obligation_id")
                or f"<waiver-{index}>"
            )
            errors = waiver_module.verify_waiver(row, ledger, key=key)
            for error in errors:
                blockers.append(f"{label}：豁免校验失败：{error}")
            if not errors:
                verified_waivers.append(row)
            if str(row.get("risk_level") or "").upper() == "CRITICAL":
                signoff = row.get("release_signoff") or artifact_signoff
                if not _valid_release_signoff(signoff):
                    blockers.append(
                        f"{label}：CRITICAL 豁免缺少发布签核 release_signoff"
                    )

        # 发布门禁必须应用已验证 waiver 的调和视图，而不是原始状态。
        context = load_coverage_context(
            artifacts, verified_waivers=verified_waivers
        )
        for obligation in context["obligations"]:
            obligation_id = _obligation_id(obligation)
            status = obligation.get("status")
            risk = str(obligation.get("risk_level") or "").upper()
            if status in {"uncovered", "stale"}:
                blockers.append(
                    f"{obligation_id}：发布前义务状态为 {status}"
                )
            elif status == "point_covered":
                blockers.append(
                    f"{obligation_id}：发布前义务只有点级覆盖（point_covered）"
                )
            elif status == "pending" and risk in _HIGH_RISK:
                blockers.append(
                    f"{obligation_id}：{risk} 义务仍为 pending"
                )

        summary = ledger.get("summary") if isinstance(ledger, dict) else None
        if not isinstance(summary, dict) or not summary:
            blockers.append("台账缺少 summary")

    return blockers, warnings


def _check_g2(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    strategy = artifacts.get("strategy_ir")
    if not isinstance(strategy, dict):
        blockers.append("缺少策略 IR")
        return blockers, warnings

    scope = strategy.get("scope")
    if not isinstance(scope, dict) or not scope.get("in_scope"):
        blockers.append("策略：in_scope 缺失或为空")

    objectives = strategy.get("objectives")
    if not isinstance(objectives, list) or not objectives:
        blockers.append("策略：缺少 objectives")

    if strategy.get("risk_level") not in ("LOW", "MEDIUM", "HIGH", "CRITICAL"):
        blockers.append("策略：risk_level 缺失或非法")

    methods = strategy.get("methods")
    if not isinstance(methods, list) or not methods:
        blockers.append("策略：没有选择任何测试方法")
    else:
        for index, method in enumerate(methods):
            if not isinstance(method, dict):
                blockers.append(f"策略：method[{index}] 不是对象")
                continue
            name = method.get("name") or f"method[{index}]"
            if not method.get("name"):
                blockers.append(f"策略：method[{index}] 缺少 name")
            if not method.get("rationale"):
                blockers.append(f"策略：方法 {name} 缺少 rationale")
            if not method.get("risks_covered"):
                warnings.append(f"策略：方法 {name} 没有覆盖任何列出的风险")

    for index, method in enumerate(strategy.get("inapplicable_methods", []) or []):
        if not isinstance(method, dict) or not method.get("reason"):
            blockers.append(
                f"策略：不适用方法[{index}] 缺少 reason"
            )

    if _explicit_obligation_profile(artifacts):
        blockers.extend(_strategy_coverage_blockers(artifacts, strategy))

    return blockers, warnings


# 方法名 → family 的确定性映射，用于 G2 的方法-维度覆盖检查。
_FAMILY_METHODS: dict[str, set[str]] = {
    "boundary": {"boundary-value", "out-of-range"},
    "functional": {
        "equivalence-partitioning", "invalid-value", "scenario",
        "business-process", "cause-effect",
    },
    "decision": {"decision-table", "cause-effect"},
    "state": {"state-transition"},
    "permission": {"state-transition", "scenario", "business-process"},
    "data": {
        "data-integrity", "data-consistency", "uniqueness", "idempotency",
        "transaction-integrity", "data-migration", "data-recovery",
        "pairwise", "orthogonal-array", "n-wise", "parameter-combination",
    },
    "exception": {
        "null", "invalid-value", "out-of-range", "timeout",
        "network-failure", "retry", "partial-success", "concurrency",
        "resource-exhaustion", "exception-recovery",
    },
    "interface": {
        "scenario", "boundary-value", "equivalence-partitioning",
    },
    "quality": {
        "performance", "reliability", "compatibility", "usability",
        "maintainability", "scalability", "observability",
    },
    "security": {"security", "adversarial"},
    "time": {"boundary-value", "scenario"},
    "i18n": {"boundary-value", "scenario"},
}


def _strategy_coverage_blockers(artifacts: dict, strategy: dict) -> list[str]:
    """G2：coverage_targets 必须声明 family/风险层，方法需覆盖声明的维度。"""
    from .rules import VALIDATORS

    blockers: list[str] = []
    targets = strategy.get("coverage_targets")
    if not isinstance(targets, dict) or not targets:
        return ["策略：coverage_targets 缺失，无法声明覆盖目标"]
    nested = targets.get("families")
    nested = nested if isinstance(nested, dict) else {}

    def declared_families() -> set[str]:
        scalar_keys = {
            "requirements", "obligations", "point_obligation_coverage_min",
            "g3_point_obligation_coverage_min", "g3", "risk_tiers", "tiers",
        }
        found = {key for key in targets if key not in scalar_keys}
        found.update(nested)
        return found

    families_declared = declared_families()
    method_names = {
        str(method.get("name"))
        for method in strategy.get("methods") or []
        if isinstance(method, dict) and method.get("name")
    }
    test_dimensions = [
        str(item) for item in strategy.get("test_dimensions") or []
        if isinstance(item, str) and item
    ]
    for family in test_dimensions:
        if family not in families_declared:
            blockers.append(
                f"策略：family {family} 未在 coverage_targets 声明目标"
            )
        expected_methods = _FAMILY_METHODS.get(family)
        if expected_methods and not (method_names & expected_methods):
            blockers.append(
                f"策略：family {family} 没有对应的测试方法"
            )

    # 台账已在场时复用 QA-COV-116，保证 family 与风险层目标齐全。
    if _rows(artifacts, "coverage_obligation_ir", "obligations"):
        blockers.extend(
            VALIDATORS["coverage_targets_declared"](
                {"id": "QA-COV-116"}, artifacts
            )
        )
    return blockers


def _check_g3(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    requirements = _rows(artifacts, "requirement_ir", "requirements")
    points = _rows(artifacts, "test_point_ir", "test_points")

    if not requirements:
        blockers.append("需求 IR 缺失或为空")
    if not points:
        blockers.append("测试点 IR 缺失或为空")

    points_by_requirement: dict[str, list[dict]] = {}
    for point in points:
        for requirement_id in point.get("requirement_ids", []) or []:
            points_by_requirement.setdefault(requirement_id, []).append(point)

    for requirement in requirements:
        requirement_id = requirement.get("id")
        if not requirement_id:
            blockers.append("存在缺少 id 的需求")
            continue
        linked = points_by_requirement.get(requirement_id, [])

        if requirement.get("priority") == "P0" and not linked:
            blockers.append(f"{requirement_id}：P0 需求没有测试点")

        if requirement.get("boundaries") and not any(
            point.get("category") == "boundary" for point in linked
        ):
            blockers.append(
                f"{requirement_id}：边界条件没有边界测试点"
            )

        if requirement.get("roles") and not any(
            point.get("category") == "permission" for point in linked
        ):
            blockers.append(
                f"{requirement_id}：角色/权限没有权限测试点"
            )

        if requirement.get("exceptions") and not any(
            point.get("category") == "exception" for point in linked
        ):
            blockers.append(
                f"{requirement_id}：异常路径没有异常测试点"
            )

        if requirement.get("states") and not any(
            point.get("category") == "state" for point in linked
        ):
            blockers.append(
                f"{requirement_id}：状态变化没有状态测试点"
            )

    if _coverage_active(artifacts):
        ledger = artifacts.get("coverage_obligation_ir")
        if not isinstance(ledger, dict):
            blockers.append(_missing_ledger_blocker(artifacts))
        else:
            blockers.extend(_sealed_ledger_blockers(ledger))
        obligations = _rows(artifacts, "coverage_obligation_ir", "obligations")
        if not obligations:
            blockers.append("覆盖义务台账为空")
        known_ids = {
            _obligation_id(obligation) for obligation in obligations
        }

        summary = ledger.get("summary") if isinstance(ledger, dict) else None
        if isinstance(summary, dict) and any(
            status in summary for status in OBLIGATION_STATUSES
        ):
            counts = _status_counts(obligations)
            for status in OBLIGATION_STATUSES:
                if status in summary and summary.get(status) != counts[status]:
                    blockers.append(
                        f"台账 summary 计数与明细不一致：{status}"
                    )

        for point in points:
            for obligation_id in point.get("coverage_obligation_ids") or []:
                if (
                    isinstance(obligation_id, str)
                    and obligation_id
                    and obligation_id not in known_ids
                ):
                    blockers.append(
                        f"{point.get('id', '<unknown>')}：引用未知覆盖义务 "
                        f"{obligation_id}"
                    )

        point_evidence = _point_evidence_index(artifacts)
        for obligation in obligations:
            obligation_id = _obligation_id(obligation)
            status = obligation.get("status")
            if status == "point_covered":
                entries = point_evidence.get(obligation_id, [])
                if not entries or not any(
                    verify_evidence(obligation, entry) for entry in entries
                ):
                    blockers.append(
                        f"{obligation_id}：point_covered 义务缺少匹配的"
                        "测试点证据"
                    )
            risk = str(obligation.get("risk_level") or "").upper()
            if risk not in _HIGH_RISK:
                continue
            if status == "uncovered":
                blockers.append(
                    f"{obligation_id}：{risk} 义务在 G3 仍未覆盖"
                )
            elif status == "stale":
                blockers.append(
                    f"{obligation_id}：{risk} 义务为 stale，需重新调和"
                )
            elif status not in _G3_HIGH_RISK_ALLOWED:
                blockers.append(
                    f"{obligation_id}：{risk} 义务状态 {status!r} 不满足 G3"
                )

        target = _point_target(artifacts.get("strategy_ir"))
        if target is not None:
            value = coverage_metrics(ledger).get(
                "point_obligation_coverage", 0.0
            )
            if value + 1e-9 < target:
                blockers.append(
                    f"点级覆盖率 {value:.3f} 低于 G3 目标 {target:.3f}"
                )

        # 策略已在场时，在 G3 上执行覆盖目标与重复处置规则。
        if isinstance(artifacts.get("strategy_ir"), dict):
            from .rules import VALIDATORS

            for validation in (
                "coverage_targets_declared",
                "no_duplicate_obligation_disposition",
            ):
                validator = VALIDATORS.get(validation)
                if validator is not None:
                    blockers.extend(
                        validator({"id": validation}, artifacts)
                    )

    return blockers, warnings


def _check_change_g1(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    change_ir = artifacts.get("change_ir")
    if not isinstance(change_ir, dict) or not change_ir.get("changes"):
        blockers.append("变更 IR 缺失或为空")
        return blockers, warnings

    for change in change_ir.get("changes", []) or []:
        if not isinstance(change, dict):
            continue
        change_id = change.get("change_id", "<unknown>")
        if change.get("change_type") == "CONFLICT":
            blockers.append(f"{change_id}：存在未解决的文档冲突")
        if change.get("requires_confirmation") is True:
            blockers.append(f"{change_id}：需要用户确认")
    return blockers, warnings


def _check_change_g4(artifacts: dict[str, dict]) -> tuple[list[str], list[str]]:
    blockers: list[str] = []
    warnings: list[str] = []

    verification = artifacts.get("unaffected_verification")
    if not isinstance(verification, dict):
        blockers.append("缺少确定性的未受影响资产校验")
    elif verification.get("verification_status") != "pass":
        blockers.append("未受影响资产校验失败")

    report = artifacts.get("regression_report")
    if not isinstance(report, dict):
        blockers.append("缺少回归报告")
        return blockers, warnings

    if report.get("review_status") != "COMPLETE":
        blockers.append("回归报告未完成")
    if report.get("verdict") != "pass":
        blockers.append(f"回归结论为 {report.get('verdict')!r}，不是 'pass'")
    if not report.get("unaffected_assets_verified"):
        blockers.append("未验证未受影响资产保持不变")
    if report.get("regressions"):
        blockers.append("回归报告包含回归项")

    return blockers, warnings


def check_gate(
    gate: str,
    artifacts: dict[str, dict],
    checked_at: str = "1970-01-01T00:00:00Z",
) -> dict:
    normalized = gate.upper()
    if normalized == "G1":
        blockers, warnings = _check_g1(artifacts)
    elif normalized == "G2":
        blockers, warnings = _check_g2(artifacts)
    elif normalized == "G3":
        blockers, warnings = _check_g3(artifacts)
    elif normalized == "G4":
        blockers, warnings = _check_g4(artifacts)
    elif normalized == "G5":
        blockers, warnings = _check_g5(artifacts)
    elif normalized == "C-G1":
        blockers, warnings = _check_change_g1(artifacts)
    elif normalized == "C-G4":
        blockers, warnings = _check_change_g4(artifacts)
    else:
        raise ValueError(f"不支持的门禁：{gate}")

    return {
        "gate": normalized,
        "status": "fail" if blockers else "pass",
        "blockers": blockers,
        "warnings": warnings,
        "checked_at": checked_at,
    }
