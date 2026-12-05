"""确定性的设计与变更质量指标。"""
from __future__ import annotations

import re
from collections import Counter
from datetime import datetime, timezone

from .coverage import coverage_metrics as _coverage_metrics

_RISK_WEIGHTS = {"CRITICAL": 4, "HIGH": 3, "MEDIUM": 2, "LOW": 1}
_HIGH_RISK = {"CRITICAL", "HIGH"}
# spec §9.3.2：近似重复 Jaccard 告警阈值（仅 warning，不自动失败）。
NEAR_DUPLICATE_JACCARD = 0.85
_TOKEN_PATTERN = re.compile(r"[a-z0-9_]+|[一-鿿]")


def _text_tokens(value: object) -> set[str]:
    if isinstance(value, str):
        return set(_TOKEN_PATTERN.findall(value.lower()))
    if isinstance(value, dict):
        tokens: set[str] = set()
        for item in value.values():
            tokens.update(_text_tokens(item))
        return tokens
    if isinstance(value, (list, tuple)):
        tokens = set()
        for item in value:
            tokens.update(_text_tokens(item))
        return tokens
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return {str(value)}
    return set()


def _case_tokens(case: dict) -> set[str]:
    tokens = _text_tokens(case.get("steps"))
    tokens.update(_text_tokens(case.get("expected_results")))
    return tokens


def near_duplicate_warnings(
    cases: list[dict], threshold: float = NEAR_DUPLICATE_JACCARD
) -> int:
    """统计 Jaccard ≥ threshold 的近似重复用例对（只告警）。"""
    token_sets = [
        tokens for tokens in (_case_tokens(case) for case in cases) if tokens
    ]
    warnings = 0
    for index, left in enumerate(token_sets):
        for right in token_sets[index + 1:]:
            union = left | right
            if not union:
                continue
            if len(left & right) / len(union) + 1e-9 >= threshold:
                warnings += 1
    return warnings
# 九项质量自检的机器可校验键；缺任一键即视为未通过。
_QUALITY_SELF_CHECK_KEYS = (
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
_NA_STATUSES = {"not_applicable", "not_applicable_proposed"}
_WAIVER_HOLDING_STATUSES = {"waived", *_NA_STATUSES}


def _rows(artifacts: dict, artifact_type: str, field: str) -> list[dict]:
    artifact = artifacts.get(artifact_type)
    if not isinstance(artifact, dict):
        return []
    rows = artifact.get(field, [])
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict)]


def _ratio(numerator: int, denominator: int) -> float:
    if denominator <= 0:
        return 0.0
    return round(numerator / denominator, 4)


def _parse_timestamp(value) -> datetime | None:
    """解析 ISO 时间戳；无法解析时返回 None，保持指标确定。"""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def _waiver_rows(artifacts: dict) -> list[dict]:
    """读取 waiver 产物的只读副本，用于报告年龄与到期，不参与生效判定。"""
    rows: list[dict] = []
    for key in ("coverage_waiver", "coverage_waiver_ir", "waiver", "waivers"):
        value = artifacts.get(key)
        if isinstance(value, dict):
            nested = value.get("waivers")
            if isinstance(nested, list):
                rows.extend(item for item in nested if isinstance(item, dict))
            elif value.get("waiver_id"):
                rows.append(value)
        elif isinstance(value, list):
            rows.extend(item for item in value if isinstance(item, dict))
    return rows


def _approved_waivers(
    artifacts: dict,
) -> tuple[dict[str, dict], set[str]]:
    """返回 waiver 产物中的已批准记录，按 obligation_id 与 waiver_id 索引。

    仅接受带 ``approved_by`` 或 ``approved_at`` 的记录；生效验签仍由
    coverage/gate 负责，这里只做确定性报告与闭环判定。
    """
    by_obligation: dict[str, dict] = {}
    waiver_ids: set[str] = set()
    for row in _waiver_rows(artifacts):
        if not (row.get("approved_by") or row.get("approved_at")):
            continue
        obligation_id = row.get("obligation_id")
        if isinstance(obligation_id, str) and obligation_id:
            by_obligation.setdefault(obligation_id, row)
        waiver_id = row.get("waiver_id")
        if isinstance(waiver_id, str) and waiver_id:
            waiver_ids.add(waiver_id)
    return by_obligation, waiver_ids


def _waiver_metrics(ledger: dict, artifacts: dict) -> dict:
    """汇总已生效 waiver 的风险分布、最大年龄与 30 天内到期数量。

    waiver 包括 ``status == "waived"``，以及高风险 N/A 由
    ``disposition.waiver_id`` 或 waiver 产物 ``obligation_id`` 持有的
    人工豁免（§6.4）；后者兼容 reconcile 剥离 ``waiver_id`` 的形态。
    年龄与到期均相对台账 ``created_at``；缺失或为 epoch 时改用
    ``max(approved_at)``，不使用墙上时钟，保证重跑结果一致。
    """
    obligations = ledger.get("obligations")
    if not isinstance(obligations, list):
        obligations = []
    approved_by_obligation, _ = _approved_waivers(artifacts)

    held: list[dict] = []
    for row in obligations:
        if not isinstance(row, dict):
            continue
        if row.get("status") not in _WAIVER_HOLDING_STATUSES:
            continue
        disposition = row.get("disposition")
        disposition = disposition if isinstance(disposition, dict) else {}
        obligation_id = row.get("obligation_id")
        waiver = approved_by_obligation.get(
            str(obligation_id or "")
        ) if obligation_id else None
        if not disposition.get("waiver_id") and waiver is None:
            continue
        held.append({"obligation": row, "waiver": waiver or {}})

    by_risk = Counter(
        str(item["obligation"].get("risk_level") or "UNKNOWN")
        for item in held
    )

    details: list[dict] = []
    for item in held:
        obligation = item["obligation"]
        disposition = obligation.get("disposition")
        disposition = disposition if isinstance(disposition, dict) else {}
        waiver = item["waiver"]
        details.append(
            {
                "approved_at": waiver.get("approved_at")
                or disposition.get("approved_at"),
                "expires_at": disposition.get("expires_at")
                or waiver.get("expires_at"),
            }
        )

    reference = _parse_timestamp(ledger.get("created_at"))
    if reference is not None and reference.year <= 1970:
        # epoch 是占位生成时间，不能作为 waiver 年龄基线。
        reference = None
    if reference is None:
        approved = [
            parsed
            for parsed in (
                _parse_timestamp(item["approved_at"]) for item in details
            )
            if parsed is not None
        ]
        reference = max(approved) if approved else None

    max_age_days = 0
    expiring = 0
    if reference is not None:
        for item in details:
            approved = _parse_timestamp(item["approved_at"])
            if approved is not None:
                age = int((reference - approved).total_seconds() // 86400)
                max_age_days = max(max_age_days, age)
            expires = _parse_timestamp(item["expires_at"])
            if expires is not None:
                remaining = (expires - reference).total_seconds() / 86400
                if 0 <= remaining <= 30:
                    expiring += 1

    return {
        "waiver_count_by_risk": dict(sorted(by_risk.items())),
        # 负年龄（时钟漂移/未来时间）按 0 处理。
        "waiver_age_days_max": max(max_age_days, 0),
        "waivers_expiring_within_30d": expiring,
    }


def _case_quality_pass_rate(cases: list[dict]) -> float:
    """九项自检全部为 pass 的用例占已自检用例的比例。

    仅当九项自检键齐全且每项 ``status == "pass"`` 时该用例才算通过；
    legacy 用例未携带 ``quality_self_check`` 时不计入分母，零分母返回 1.0。
    """
    checked = [
        case.get("quality_self_check")
        for case in cases
        if isinstance(case.get("quality_self_check"), dict)
    ]
    if not checked:
        return 1.0
    passing = 0
    for checks in checked:
        if not all(key in checks for key in _QUALITY_SELF_CHECK_KEYS):
            continue
        if all(
            _self_check_status(checks.get(key)) == "pass"
            for key in _QUALITY_SELF_CHECK_KEYS
        ):
            passing += 1
    return _ratio(passing, len(checked))


def _self_check_status(value) -> str:
    if isinstance(value, dict):
        return str(value.get("status") or "").lower()
    return str(value or "").lower()


def _risk_closure_weighted(
    obligations: list[dict],
    approved_by_obligation: dict[str, dict],
) -> float:
    """CRITICAL/HIGH 风险闭环率，纳入已批准 waiver 与 N/A 豁免。

    ``Σ(weight × closed) / Σ(weight × total)``，仅统计 CRITICAL/HIGH；
    closed 包括 covered、waived，以及持有匹配已批准 waiver
    （waiver 产物 ``obligation_id`` 或 ``disposition.waiver_id``）的 N/A。
    无 CRITICAL/HIGH 义务时返回 1.0。
    """
    weight_total = 0
    weight_closed = 0
    for obligation in obligations:
        risk = str(obligation.get("risk_level") or "").upper()
        if risk not in _HIGH_RISK:
            continue
        weight = _RISK_WEIGHTS[risk]
        weight_total += weight
        status = obligation.get("status")
        closed = status in {"covered", "waived"}
        if not closed and status in _NA_STATUSES:
            disposition = obligation.get("disposition")
            disposition = disposition if isinstance(disposition, dict) else {}
            obligation_id = str(obligation.get("obligation_id") or "")
            closed = bool(disposition.get("waiver_id")) or (
                obligation_id in approved_by_obligation
            )
        if closed:
            weight_closed += weight
    if weight_total <= 0:
        return 1.0
    return round(weight_closed / weight_total, 4)


def _coverage_profile(artifacts: dict) -> str | None:
    for key in ("coverage_profile", "run", "run_manifest", "run_json",
                "run_metadata"):
        row = artifacts.get(key)
        if isinstance(row, str) and key == "coverage_profile":
            return row
        if isinstance(row, dict):
            value = row.get("coverage_profile") or row.get("profile")
            if isinstance(value, str):
                return value
    return None


def _requires_ledger(artifacts: dict) -> bool:
    profile = _coverage_profile(artifacts)
    if profile == "legacy":
        return False
    if profile is not None:
        return True
    test_case_ir = artifacts.get("test_case_ir")
    return (
        isinstance(test_case_ir, dict)
        and str(test_case_ir.get("schema_version")) == "2.0"
    )


def _obligation_metrics(artifacts: dict, cases: list[dict]) -> dict:
    """合并 coverage.coverage_metrics 并补充 waiver/评审员/用例质量指标。"""
    ledger = artifacts.get("coverage_obligation_ir")
    metrics: dict = {
        "obligation_total": 0,
        "obligation_disposition_completeness": 1.0,
        "point_obligation_coverage": 1.0,
        "obligation_evidence_coverage": 1.0,
        "tuple_coverage": 1.0,
        "obligation_coverage_by_family": {},
        "obligation_coverage_by_risk_tier": {},
        "risk_coverage_weighted": 1.0,
        "risk_closure_weighted": 1.0,
        "critical_obligation_evidence_coverage": 1.0,
        "stale_obligations": 0,
        "reviewer_obligations_added": 0,
        "reviewer_obligations_unaddressed": 0,
        "waiver_count_by_risk": {},
        "waiver_age_days_max": 0,
        "waivers_expiring_within_30d": 0,
        "case_quality_machine_checks_pass_rate": _case_quality_pass_rate(cases),
    }
    if not isinstance(ledger, dict):
        if _requires_ledger(artifacts):
            # obligation-v1 缺少台账不是“没有对象可覆盖”，而是治理缺口：
            # 覆盖率类指标归零，避免 eval 用默认 1.0 静默通过。
            for key in (
                "obligation_disposition_completeness",
                "point_obligation_coverage",
                "obligation_evidence_coverage",
                "tuple_coverage",
                "risk_coverage_weighted",
                "risk_closure_weighted",
                "critical_obligation_evidence_coverage",
            ):
                metrics[key] = 0.0
        return metrics

    coverage = _coverage_metrics(ledger)
    by_risk = coverage.get("by_risk_tier") or {}
    critical = by_risk.get("CRITICAL") if isinstance(by_risk, dict) else None
    critical = critical if isinstance(critical, dict) else {}
    obligations = [
        row
        for row in (ledger.get("obligations") or [])
        if isinstance(row, dict)
    ]
    reviewer = [
        row
        for row in obligations
        if str(row.get("origin") or "").lower() in {"reviewer", "review"}
    ]
    approved_by_obligation, _ = _approved_waivers(artifacts)
    metrics.update(
        {
            "obligation_total": coverage.get("obligation_total", 0),
            "obligation_disposition_completeness": coverage.get(
                "obligation_disposition_completeness", 1.0
            ),
            "point_obligation_coverage": coverage.get(
                "point_obligation_coverage", 1.0
            ),
            "obligation_evidence_coverage": coverage.get(
                "obligation_evidence_coverage", 1.0
            ),
            "tuple_coverage": coverage.get("tuple_coverage", 1.0),
            "obligation_coverage_by_family": coverage.get("by_family") or {},
            "obligation_coverage_by_risk_tier": by_risk,
            "risk_coverage_weighted": coverage.get(
                "risk_coverage_weighted", 1.0
            ),
            "risk_closure_weighted": _risk_closure_weighted(
                obligations, approved_by_obligation
            ),
            "critical_obligation_evidence_coverage": critical.get(
                "obligation_evidence_coverage", 1.0
            ),
            "stale_obligations": coverage.get("stale", 0),
            "reviewer_obligations_added": len(reviewer),
            "reviewer_obligations_unaddressed": sum(
                1
                for row in reviewer
                if row.get("status") not in {"covered", "not_applicable", "waived"}
            ),
        }
    )
    metrics.update(_waiver_metrics(ledger, artifacts))
    return metrics


def compute_design_metrics(artifacts: dict, traceability: dict) -> dict:
    requirements = _rows(artifacts, "requirement_ir", "requirements")
    rules = _rows(artifacts, "business_rule_ir", "rules")
    points = _rows(artifacts, "test_point_ir", "test_points")
    cases = _rows(artifacts, "test_case_ir", "test_cases")

    requirement_ids = {row["id"] for row in requirements if row.get("id")}
    rule_ids = {row["id"] for row in rules if row.get("id")}
    point_ids = {row["id"] for row in points if row.get("id")}

    covered_rule_ids: set[str] = set()
    for point in points:
        for rule_id in point.get("rule_ids", []) or []:
            if rule_id in rule_ids:
                covered_rule_ids.add(rule_id)

    covered_point_ids: set[str] = set()
    for case in cases:
        for point_id in case.get("test_point_ids", []) or []:
            if point_id in point_ids:
                covered_point_ids.add(point_id)

    coverage = traceability.get("coverage", {}) if isinstance(traceability, dict) else {}
    requirement_total = coverage.get("requirements", {}).get(
        "total", len(requirement_ids)
    )
    requirement_covered = coverage.get("requirements", {}).get("covered", 0)
    point_total = coverage.get("test_points", {}).get("total", len(point_ids))
    point_covered = coverage.get("test_points", {}).get("covered", 0)

    acceptance_covered = sum(
        1 for requirement in requirements if requirement.get("acceptance_criteria")
    )
    duplicate_count = len(cases) - len(
        {case.get("case_id") for case in cases if case.get("case_id")}
    )
    unsupported_assumptions = sum(
        1
        for requirement in requirements
        if requirement.get("status") == "active"
        and requirement.get("trust_level")
        in ("ai_inference", "pending_assumption")
    )

    nodes = traceability.get("nodes", []) if isinstance(traceability, dict) else []
    orphans = traceability.get("orphans", {}) if isinstance(traceability, dict) else {}
    orphan_count = sum(
        len(value) for value in orphans.values() if isinstance(value, list)
    )
    total_nodes = len(nodes) if nodes else (
        len(requirement_ids) + len(rule_ids) + len(point_ids) + len(cases)
    )
    traceability_completeness = (
        round(1 - orphan_count / total_nodes, 4) if total_nodes else 1.0
    )

    result = {
        "requirement_coverage": _ratio(requirement_covered, requirement_total),
        "test_point_coverage": _ratio(point_covered, point_total),
        "business_rule_coverage": _ratio(len(covered_rule_ids), len(rule_ids)),
        "acceptance_criteria_coverage": _ratio(
            acceptance_covered, len(requirements)
        ),
        "duplicate_rate": _ratio(duplicate_count, len(cases)),
        "near_duplicate_warnings": near_duplicate_warnings(cases),
        "unsupported_assumption_rate": _ratio(
            unsupported_assumptions, len(requirements)
        ),
        "traceability_completeness": traceability_completeness,
        "counts": {
            "requirements": len(requirements),
            "business_rules": len(rules),
            "test_points": len(points),
            "test_cases": len(cases),
        },
    }
    result.update(_obligation_metrics(artifacts, cases))
    return result


def compute_change_metrics(change_set: dict, impact: dict) -> dict:
    changes = change_set.get("changes", []) if isinstance(change_set, dict) else []
    affected = impact.get("affected_assets", []) if isinstance(impact, dict) else []

    action_counts = Counter(
        item.get("action", "UNKNOWN")
        for item in changes
        if isinstance(item, dict)
    )
    impact_level_counts = Counter(
        item.get("impact_level", "UNKNOWN")
        for item in affected
        if isinstance(item, dict)
    )

    return {
        "action_counts": dict(action_counts),
        "impact_level_counts": dict(impact_level_counts),
        "affected_assets": len(affected),
        "changes": len(changes),
    }
