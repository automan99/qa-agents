"""规则加载、选择、校验与可机器检查的合规验证。"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

import yaml

from .coverage import compute_intent_hash

REQUIRED_FIELDS = ("id", "name", "scope", "type", "instruction")
RULE_TYPES = {"mandatory", "default", "supplementary", "forbidden"}
SCOPES = ("global", "domain", "project", "user")
SCOPE_RANK = {"global": 0, "domain": 1, "project": 2, "user": 3}
RISK_LEVELS = ("CRITICAL", "HIGH", "MEDIUM", "LOW")
_HIGH_RISK = {"HIGH", "CRITICAL"}
# 已处置：covered/not_applicable/waived 为终态，pending 为显式延期处置。
_DISPOSITIONED_STATUSES = {"covered", "not_applicable", "waived", "pending"}
# 终态：用例级证据闭环；pending 不算闭环。
_TERMINAL_STATUSES = {"covered", "not_applicable", "waived"}


def load_rules(root: Path) -> list[dict]:
    root = Path(root)
    if root.is_file():
        paths = [root]
    elif root.exists():
        paths = sorted(root.rglob("*.yaml"))
    else:
        return []

    rules: list[dict] = []
    for path in paths:
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
        except (OSError, yaml.YAMLError):
            continue
        if isinstance(data, dict) and data.get("id"):
            rules.append(data)
    return rules


def validate_rules(rules: list[dict]) -> list[str]:
    errors: list[str] = []
    seen: set[tuple[str, str]] = set()
    for rule in rules:
        if not isinstance(rule, dict):
            errors.append("规则不是对象")
            continue
        rule_id = rule.get("id", "<unknown>")
        for field in REQUIRED_FIELDS:
            if not rule.get(field):
                errors.append(f"{rule_id}：缺少 {field}")
        if rule.get("type") not in RULE_TYPES:
            errors.append(f"{rule_id}：type 非法 {rule.get('type')!r}")
        key = (str(rule.get("scope")), str(rule_id))
        if key in seen:
            errors.append(f"作用域内规则 ID 重复：{rule_id}")
        seen.add(key)
        if "priority" in rule and not isinstance(rule["priority"], int):
            errors.append(f"{rule_id}：priority 必须是整数")
        if "overrides" in rule and not isinstance(rule["overrides"], list):
            errors.append(f"{rule_id}：overrides 必须是列表")
        if "risk_tiers" in rule:
            tiers = rule["risk_tiers"]
            if not isinstance(tiers, list) or not tiers:
                errors.append(f"{rule_id}：risk_tiers 必须是非空列表")
            elif any(str(tier).upper() not in RISK_LEVELS for tier in tiers):
                errors.append(f"{rule_id}：risk_tiers 含非法风险层")
        if "schema_versions" in rule:
            versions = rule["schema_versions"]
            if (
                not isinstance(versions, list)
                or not versions
                or any(
                    not isinstance(version, str) or not version
                    for version in versions
                )
            ):
                errors.append(f"{rule_id}：schema_versions 必须是非空字符串列表")
        if "severity" in rule and (
            not isinstance(rule["severity"], str) or not rule["severity"]
        ):
            errors.append(f"{rule_id}：severity 必须是非空字符串")
        if "applies_when" in rule and not isinstance(
            rule["applies_when"], (str, list)
        ):
            errors.append(f"{rule_id}：applies_when 必须是字符串或列表")
    return errors


def _rule_matches_facts(rule: dict, facts: set[str] | None) -> bool:
    """按 schema/风险层事实裁剪规则；facts 缺失时不做额外裁剪。"""
    if facts is None:
        return True
    schema_versions = rule.get("schema_versions")
    if schema_versions:
        schema_facts = {
            str(fact) for fact in facts if str(fact).startswith("schema_version_")
        }
        if schema_facts:
            allowed: set[str] = set()
            for version in schema_versions:
                allowed.add(f"schema_version_{version}")
                allowed.add(f"schema_version_{str(version).split('.')[0]}")
            if not schema_facts & allowed:
                return False
    risk_tiers = rule.get("risk_tiers")
    if risk_tiers:
        tier_facts = {
            str(fact) for fact in facts if str(fact).startswith("risk_tier_")
        }
        if tier_facts:
            allowed = {
                f"risk_tier_{str(tier).upper()}" for tier in risk_tiers
            }
            if not tier_facts & allowed:
                return False
    applies_when = rule.get("applies_when")
    if applies_when:
        required = (
            {applies_when}
            if isinstance(applies_when, str)
            else set(applies_when)
        )
        if not required.issubset(facts):
            return False
    return True


def select_rules(
    rules: list[dict],
    scopes: list[str],
    facts: set[str] | None = None,
) -> list[dict]:
    selected: list[dict] = []
    scope_set = set(scopes)
    for rule in rules:
        if not isinstance(rule, dict):
            continue
        if rule.get("enabled", True) is False:
            continue
        if rule.get("scope") not in scope_set:
            continue
        conditions = set(rule.get("condition", []) or [])
        if facts is not None and not conditions.issubset(facts):
            continue
        if not _rule_matches_facts(rule, facts):
            continue
        selected.append(rule)
    return sorted(
        selected,
        key=lambda item: (-int(item.get("priority", 0)), str(item.get("id"))),
    )


def load_rule_scopes(root: Path) -> dict[str, list[dict]]:
    base = Path(root)
    if (base / "rules").is_dir():
        base = base / "rules"
    return {
        scope: load_rules(base / scope)
        for scope in SCOPES
        if (base / scope).exists()
    }


def _load_rule_file(path: Path) -> tuple[dict | None, str | None]:
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        return None, f"{path}：规则无法解析（{exc}）"
    if not isinstance(data, dict) or not data.get("id"):
        return None, f"{path}：规则必须是包含非空 id 的映射"
    return data, None


def load_rule_layers(root: Path) -> tuple[list[dict], list[str]]:
    """加载分层规则树，并验证每条规则的目录作用域。

    含作用域目录的根目录按分层布局处理；其他文件或目录按平铺方式加载，错误报告方式相同。"""
    base = Path(root)
    if (base / "rules").is_dir():
        base = base / "rules"
    if not (base.is_dir() and any((base / scope).is_dir() for scope in SCOPES)):
        if base.is_file():
            paths = [base]
        elif base.is_dir():
            paths = sorted(base.rglob("*.yaml"))
        else:
            return [], []
        rules: list[dict] = []
        errors: list[str] = []
        for path in paths:
            data, error = _load_rule_file(path)
            if error:
                errors.append(error)
            elif data is not None:
                rules.append(data)
        return rules, errors

    rules = []
    errors = []
    for scope in SCOPES:
        scope_dir = base / scope
        if not scope_dir.is_dir():
            continue
        for path in sorted(scope_dir.rglob("*.yaml")):
            data, error = _load_rule_file(path)
            if error:
                errors.append(error)
                continue
            assert data is not None
            rules.append(data)
            declared = str(data.get("scope"))
            if declared != scope:
                errors.append(
                    f"{data.get('id')}：scope {declared!r} 与目录 {scope} 不匹配"
                )
    return rules, errors


def resolve_rule_conflicts(rules: list[dict]) -> tuple[list[dict], list[str]]:
    """解析作用域优先级，同时不让低作用域削弱强制规则。"""
    copies = [dict(rule) for rule in rules if isinstance(rule, dict)]
    by_id: dict[str, list[dict]] = {}
    for rule in copies:
        rule_id = rule.get("id")
        if rule_id:
            by_id.setdefault(str(rule_id), []).append(rule)

    conflicts: list[str] = []
    for rule_id, items in by_id.items():
        if len(items) < 2:
            continue
        ordered = sorted(
            items, key=lambda item: SCOPE_RANK.get(str(item.get("scope")), -1)
        )
        highest = ordered[-1]
        for lower in ordered[:-1]:
            if lower.get("type") == "mandatory":
                conflicts.append(
                    f"{rule_id}：位于 {lower.get('scope')} 的强制规则不能被 "
                    f"{highest.get('scope')} 替换"
                )
            else:
                lower["_overridden_by"] = highest.get("id")

    for rule in copies:
        for target_id in rule.get("overrides", []) or []:
            targets = by_id.get(str(target_id), [])
            if not targets:
                conflicts.append(
                    f"{rule.get('id')}：不能覆盖未知规则 {target_id}"
                )
                continue
            for target in targets:
                target_rank = SCOPE_RANK.get(str(target.get("scope")), 0)
                rule_rank = SCOPE_RANK.get(str(rule.get("scope")), 0)
                if target_rank >= rule_rank:
                    conflicts.append(
                        f"{rule.get('id')}：不能在相同或更高作用域覆盖 {target_id}"
                    )
                elif target.get("type") == "mandatory":
                    conflicts.append(
                        f"{rule.get('id')}：不能覆盖强制规则 {target_id}"
                    )
                else:
                    target["_overridden_by"] = rule.get("id")

    effective = [rule for rule in copies if not rule.get("_overridden_by")]
    return effective, conflicts


def select_rules_layered(
    rules: list[dict],
    scopes: list[str],
    facts: set[str] | None = None,
) -> tuple[list[dict], list[str]]:
    effective, conflicts = resolve_rule_conflicts(rules)
    return select_rules(effective, scopes, facts), conflicts


def _rows(artifacts: dict, artifact_type: str, field: str) -> list[dict]:
    artifact = artifacts.get(artifact_type)
    if not isinstance(artifact, dict):
        return []
    rows = artifact.get(field, [])
    if not isinstance(rows, list):
        return []
    return [row for row in rows if isinstance(row, dict)]


# ---------------------------------------------------------------------------
# 覆盖义务台账与校验器
# ---------------------------------------------------------------------------

# v2 Test Case IR 专有字段；缺少 schema_version 时用它们区分 legacy 产物。
_V2_CASE_MARKERS = (
    "coverage_obligation_ids",
    "coverage_evidence",
    "quality_self_check",
    "objective",
    "postconditions",
    "pass_fail_criteria",
)


def _test_case_ir_is_legacy(test_case_ir: object) -> bool:
    """判断 Test Case IR 是否 legacy。

    显式版本优先；缺少版本时，含 v2 专有字段的夹具按 v2 处理，
    其余（空对象、仅旧字段）按 legacy 跳过，保证 v1 运行不受新规则影响。
    """
    if not isinstance(test_case_ir, dict):
        return False
    version = test_case_ir.get("schema_version")
    if version is not None:
        return str(version) != "2.0"
    cases = test_case_ir.get("test_cases")
    if not isinstance(cases, list) or not cases:
        return True
    for case in cases:
        if not isinstance(case, dict):
            continue
        if any(marker in case for marker in _V2_CASE_MARKERS):
            return False
    return True


def _coverage_ledger(artifacts: dict) -> dict | None:
    """返回可校验的覆盖义务台账；legacy 运行返回 None（所有校验器跳过）。

    显式 ``obligation-v1`` 即使在 schema 1.0 的迁移过渡态也返回台账，使覆盖
    与追溯规则运行；显式 ``legacy`` 始终跳过。缺少 profile 时保留原判断。
    """
    if not isinstance(artifacts, dict):
        return None
    ledger = artifacts.get("coverage_obligation_ir")
    if not isinstance(ledger, dict):
        return None
    profile = _coverage_profile(artifacts)
    if profile == "legacy":
        return None
    if profile == "obligation-v1":
        return ledger
    if _test_case_ir_is_legacy(artifacts.get("test_case_ir")):
        return None
    return ledger


def _obligation_id(obligation: dict) -> str:
    return str(
        obligation.get("obligation_id")
        or obligation.get("id")
        or "<unknown>"
    )


def _obligations(artifacts: dict) -> list[dict]:
    return _rows(artifacts, "coverage_obligation_ir", "obligations")


def _dispositions(artifacts: dict) -> list[dict]:
    return _rows(artifacts, "coverage_disposition_ir", "dispositions")


def _waivers(artifacts: dict) -> list[dict]:
    """兼容单条顶层 waiver 与 {"waivers": [...]} 两种产物形态。"""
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


def _review_obligations(artifacts: dict) -> list[dict]:
    rows: list[dict] = []
    for key in ("review_obligations", "review_obligation_ir"):
        rows.extend(_rows(artifacts, key, "obligations"))
    return rows


def _non_empty(value: object) -> bool:
    if value is None:
        return False
    if isinstance(value, (str, list, dict, tuple, set)):
        return len(value) > 0
    return True


def _expected_value_errors(
    rule: dict, obligations: list[dict]
) -> list[str]:
    """equals/enum 证据必须有可推导的期望值，否则只是“字段填了”。"""
    errors: list[str] = []
    rule_id = rule.get("id", "<unknown>")
    for obligation in obligations:
        expected = obligation.get("expected_values")
        expected = expected if isinstance(expected, dict) else {}
        for spec in obligation.get("required_evidence") or []:
            if not isinstance(spec, dict):
                continue
            if spec.get("match") not in {"equals", "enum"}:
                continue
            field = spec.get("field")
            if field and field not in expected:
                errors.append(
                    f"{_obligation_id(obligation)}：required_evidence 字段 "
                    f"{field!r} 缺少可推导期望值（规则 {rule_id}）"
                )
    return errors


def _evidence_matches(
    spec: dict,
    evidence: dict,
    expected: dict,
) -> bool:
    field = spec.get("field")
    if not isinstance(field, str) or not field or field not in evidence:
        return False
    value = evidence.get(field)
    match = spec.get("match") or "present"
    if match == "equals":
        return field in expected and value == expected[field]
    if match == "enum":
        allowed = expected.get(field)
        if isinstance(allowed, (list, tuple, set)):
            return value in allowed
        return field in expected and value == allowed
    if match == "regex":
        pattern = expected.get(field)
        if not isinstance(pattern, str):
            return False
        try:
            return re.fullmatch(pattern, str(value)) is not None
        except re.error:
            return False
    if match in {"present", "non_empty"}:
        return _non_empty(value)
    # 未知匹配方式 fail closed。
    return False


def _case_evidence_for(artifacts: dict, obligation_id: str) -> list[dict]:
    evidence_rows: list[dict] = []
    for case in _rows(artifacts, "test_case_ir", "test_cases"):
        evidence = case.get("coverage_evidence")
        if not isinstance(evidence, list):
            continue
        for entry in evidence:
            if not isinstance(entry, dict):
                continue
            if str(entry.get("obligation_id")) == obligation_id:
                evidence_rows.append(entry)
    return evidence_rows


def _validate_requirement_source_refs(rule: dict, artifacts: dict) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    return [
        f"{requirement.get('id', '<unknown>')}：缺少 source_refs"
        f"（规则 {rule_id}）"
        for requirement in _rows(artifacts, "requirement_ir", "requirements")
        if not requirement.get("source_refs")
    ]


def _validate_business_rule_source_refs(rule: dict, artifacts: dict) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    return [
        f"{business_rule.get('id', '<unknown>')}：缺少 source_refs"
        f"（规则 {rule_id}）"
        for business_rule in _rows(artifacts, "business_rule_ir", "rules")
        if not business_rule.get("source_refs")
    ]


def _validate_case_expected_results(rule: dict, artifacts: dict) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    return [
        f"{case.get('case_id', '<unknown>')}：缺少 expected_results"
        f"（规则 {rule_id}）"
        for case in _rows(artifacts, "test_case_ir", "test_cases")
        if not case.get("expected_results")
    ]


def _validate_boundary_point_exists(rule: dict, artifacts: dict) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    boundary_requirements = set()
    for point in _rows(artifacts, "test_point_ir", "test_points"):
        if point.get("category") != "boundary":
            continue
        for requirement_id in point.get("requirement_ids", []) or []:
            boundary_requirements.add(requirement_id)
    errors: list[str] = []
    for requirement in _rows(artifacts, "requirement_ir", "requirements"):
        requirement_id = requirement.get("id")
        if (
            requirement.get("boundaries")
            and requirement_id not in boundary_requirements
        ):
            errors.append(
                f"{requirement_id}：边界条件没有边界测试点"
                f"（规则 {rule_id}）"
            )
    return errors


def _validate_forbidden_terms(rule: dict, artifacts: dict) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    terms = [str(term) for term in rule.get("terms", []) or []]
    artifact_types = rule.get("artifact_types")
    selected = artifacts
    if artifact_types:
        selected = {
            artifact_type: data
            for artifact_type, data in artifacts.items()
            if artifact_type in artifact_types
        }
    haystack = json.dumps(selected, ensure_ascii=False).lower()
    return [
        f"禁用词 {term!r} 出现（规则 {rule_id}）"
        for term in terms
        if term and term.lower() in haystack
    ]


# -- QA-COV-101..116 --------------------------------------------------------


def _validate_obligation_all_dispositioned(
    rule: dict, artifacts: dict
) -> list[str]:
    if _coverage_ledger(artifacts) is None:
        return []
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for obligation in _obligations(artifacts):
        status = obligation.get("status")
        if status not in _DISPOSITIONED_STATUSES:
            errors.append(
                f"{_obligation_id(obligation)}：义务未处置"
                f"（status={status!r}，规则 {rule_id}）"
            )
    return errors


def _validate_covered_obligation_has_evidence(
    rule: dict, artifacts: dict
) -> list[str]:
    if _coverage_ledger(artifacts) is None:
        return []
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for obligation in _obligations(artifacts):
        if obligation.get("status") != "covered":
            continue
        obligation_id = _obligation_id(obligation)
        required = [
            spec for spec in obligation.get("required_evidence") or []
            if isinstance(spec, dict)
        ]
        expected = obligation.get("expected_values")
        expected = expected if isinstance(expected, dict) else {}
        entries = _case_evidence_for(artifacts, obligation_id)
        if not entries:
            errors.append(
                f"{obligation_id}：covered 义务缺少用例级覆盖证据"
                f"（规则 {rule_id}）"
            )
            continue
        if not any(
            all(
                _evidence_matches(spec, entry, expected)
                for spec in required
            )
            for entry in entries
        ):
            errors.append(
                f"{obligation_id}：covered 义务证据不匹配 required_evidence"
                f"（规则 {rule_id}）"
            )
    return errors


def _validate_risk_obligation_status_complete(
    rule: dict, artifacts: dict
) -> list[str]:
    if _coverage_ledger(artifacts) is None:
        return []
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for obligation in _obligations(artifacts):
        risk = str(obligation.get("risk_level") or "").upper()
        if risk not in _HIGH_RISK:
            continue
        status = obligation.get("status")
        if status not in _TERMINAL_STATUSES:
            errors.append(
                f"{_obligation_id(obligation)}：{risk} 风险义务未闭环"
                f"（status={status!r}，规则 {rule_id}）"
            )
    return errors


def _family_completeness(
    rule: dict,
    artifacts: dict,
    family: str,
) -> tuple[list[dict], list[str]]:
    """家族义务必须在 G4 完成处置；MEDIUM/LOW 的 pending 记为残余风险。"""
    if _coverage_ledger(artifacts) is None:
        return [], []
    rule_id = rule.get("id", "<unknown>")
    obligations = [
        obligation for obligation in _obligations(artifacts)
        if obligation.get("family") == family
    ]
    errors: list[str] = []
    for obligation in obligations:
        status = obligation.get("status")
        risk = str(obligation.get("risk_level") or "").upper()
        if status in _TERMINAL_STATUSES:
            continue
        if status == "pending" and risk in {"LOW", "MEDIUM"}:
            continue
        errors.append(
            f"{_obligation_id(obligation)}：{family} 义务未完成处置"
            f"（status={status!r}，规则 {rule_id}）"
        )
    return obligations, errors


def _group_by_target(obligations: list[dict]) -> dict[str, list[dict]]:
    groups: dict[str, list[dict]] = {}
    for obligation in obligations:
        target = obligation.get("target")
        target = target if isinstance(target, dict) else {}
        key = str(
            target.get("operation_id")
            or target.get("id")
            or target.get("entity")
            or "<unknown>"
        )
        groups.setdefault(key, []).append(obligation)
    return groups


def _validate_boundary_coverage_complete(
    rule: dict, artifacts: dict
) -> list[str]:
    obligations, errors = _family_completeness(rule, artifacts, "boundary")
    errors.extend(_expected_value_errors(rule, obligations))
    return errors


def _validate_decision_rule_coverage_complete(
    rule: dict, artifacts: dict
) -> list[str]:
    obligations, errors = _family_completeness(rule, artifacts, "decision")
    errors.extend(_expected_value_errors(rule, obligations))
    return errors


def _validate_state_transition_coverage_complete(
    rule: dict, artifacts: dict
) -> list[str]:
    obligations, errors = _family_completeness(rule, artifacts, "state")
    errors.extend(_expected_value_errors(rule, obligations))
    rule_id = rule.get("id", "<unknown>")
    for target_id, group in _group_by_target(obligations).items():
        items = {
            str(item.get("coverage_item") or "")
            for item in group
        }
        dimensions = {
            str(item.get("dimension_id") or "")
            for item in group
        }
        has_valid = bool(
            items & {"transition_valid"} or dimensions & {"TRANS-VALID"}
        )
        has_invalid = bool(
            items & {"transition_invalid"} or dimensions & {"TRANS-INVALID"}
        )
        if has_valid and not has_invalid:
            errors.append(
                f"{target_id}：状态迁移缺少非法迁移覆盖（transition_invalid）"
                f"（规则 {rule_id}）"
            )
    return errors


def _validate_permission_matrix_coverage_complete(
    rule: dict, artifacts: dict
) -> list[str]:
    obligations, errors = _family_completeness(rule, artifacts, "permission")
    errors.extend(_expected_value_errors(rule, obligations))
    rule_id = rule.get("id", "<unknown>")
    for target_id, group in _group_by_target(obligations).items():
        items = {str(item.get("coverage_item") or "") for item in group}
        if "allow" in items and "deny" not in items:
            errors.append(
                f"{target_id}：权限矩阵缺少拒绝（deny）覆盖项"
                f"（规则 {rule_id}）"
            )
    return errors


def _validate_data_lifecycle_coverage_complete(
    rule: dict, artifacts: dict
) -> list[str]:
    obligations, errors = _family_completeness(rule, artifacts, "data")
    errors.extend(_expected_value_errors(rule, obligations))
    rule_id = rule.get("id", "<unknown>")
    lifecycle = {"create", "read", "update", "delete"}
    for target_id, group in _group_by_target(obligations).items():
        items = {
            str(item.get("coverage_item") or "") for item in group
        } & lifecycle
        if items and items != lifecycle:
            missing = sorted(lifecycle - items)
            errors.append(
                f"{target_id}：数据生命周期不完整，缺少 {missing}"
                f"（规则 {rule_id}）"
            )
    return errors


def _validate_interface_operation_coverage_complete(
    rule: dict, artifacts: dict
) -> list[str]:
    obligations, errors = _family_completeness(rule, artifacts, "interface")
    errors.extend(_expected_value_errors(rule, obligations))
    rule_id = rule.get("id", "<unknown>")
    for operation_id, group in _group_by_target(obligations).items():
        items = {str(item.get("coverage_item") or "") for item in group}
        if "operation" not in items:
            errors.append(
                f"{operation_id}：接口缺少 operation 覆盖项"
                f"（规则 {rule_id}）"
            )
    return errors


def _validate_exception_coverage_complete(
    rule: dict, artifacts: dict
) -> list[str]:
    obligations, errors = _family_completeness(rule, artifacts, "exception")
    errors.extend(_expected_value_errors(rule, obligations))
    rule_id = rule.get("id", "<unknown>")
    for obligation in obligations:
        if obligation.get("status") == "pending" and not obligation.get("question"):
            errors.append(
                f"{_obligation_id(obligation)}：pending 异常义务缺少问题说明"
                f"（规则 {rule_id}）"
            )
    return errors


def _validate_combinatorial_strength_met(
    rule: dict, artifacts: dict
) -> list[str]:
    ledger = _coverage_ledger(artifacts)
    if ledger is None:
        return []
    rule_id = rule.get("id", "<unknown>")
    obligations = _obligations(artifacts)
    # 与 coverage_metrics 的选择口径一致：PARAM 维度或 tuple:<index> 覆盖项。
    tuple_obligations = [
        obligation for obligation in obligations
        if str(obligation.get("dimension_id") or "") == "PARAM"
        or str(obligation.get("coverage_item") or "").startswith("tuple:")
    ]
    missing_model = [
        obligation for obligation in obligations
        if obligation.get("coverage_item") == "PARAM-MODEL-MISSING"
    ]
    errors: list[str] = []

    threshold = rule.get("min_tuple_coverage", 1.0)
    if not isinstance(threshold, (int, float)) or isinstance(threshold, bool):
        threshold = 1.0
    if tuple_obligations:
        # 与 coverage_metrics 相同：只有 status == "covered" 计入覆盖。
        covered = sum(
            1 for obligation in tuple_obligations
            if obligation.get("status") == "covered"
        )
        ratio = covered / len(tuple_obligations)
        if ratio + 1e-9 < threshold:
            errors.append(
                f"tuple_coverage {ratio:.3f}（{covered}/"
                f"{len(tuple_obligations)}）低于要求 {threshold}"
                f"（规则 {rule_id}）"
            )

    # PARAM-MODEL-MISSING 不得被静默忽略；必须 covered 或 waived。
    for obligation in missing_model:
        if obligation.get("status") not in {"covered", "waived"}:
            errors.append(
                f"{_obligation_id(obligation)}：缺少 parameter_model，"
                f"组合覆盖义务未闭环（status="
                f"{obligation.get('status')!r}，规则 {rule_id}）"
            )

    # 组合强度来自 Test Model IR 的 parameter_model，而不是义务字段。
    models = _rows(artifacts, "test_model_ir", "models")
    allow_lower = bool(rule.get("allow_lower_strength", False))
    for model in models:
        if model.get("type") != "parameter_model":
            continue
        parameters = model.get("parameters")
        factor_count = len(parameters) if isinstance(parameters, list) else 0
        declared = model.get("strength")
        if (
            factor_count >= 3
            and isinstance(declared, int)
            and not isinstance(declared, bool)
            and declared < 2
            and not allow_lower
        ):
            errors.append(
                f"{model.get('id', '<unknown>')}：{factor_count} 个参数因子的"
                f"声明组合强度 {declared} 低于 pairwise（规则 {rule_id}）"
            )
    return errors


def _validate_no_duplicate_obligation_disposition(
    rule: dict, artifacts: dict
) -> list[str]:
    if _coverage_ledger(artifacts) is None:
        return []
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    seen: set[str] = set()
    for obligation in _obligations(artifacts):
        obligation_id = _obligation_id(obligation)
        if obligation_id in seen:
            errors.append(
                f"{obligation_id}：台账中义务重复（规则 {rule_id}）"
            )
        seen.add(obligation_id)

    for label, rows in (
        ("处置提议", _dispositions(artifacts)),
        ("豁免", _waivers(artifacts)),
    ):
        counted: set[str] = set()
        for row in rows:
            obligation_id = str(row.get("obligation_id") or "")
            if not obligation_id:
                continue
            if obligation_id in counted:
                errors.append(
                    f"{obligation_id}：{label}重复（规则 {rule_id}）"
                )
            counted.add(obligation_id)

    waived_ids = {
        str(row.get("obligation_id"))
        for row in _waivers(artifacts)
        if row.get("obligation_id")
    }
    for obligation in _obligations(artifacts):
        obligation_id = _obligation_id(obligation)
        if obligation.get("status") == "covered" and obligation_id in waived_ids:
            errors.append(
                f"{obligation_id}：已 covered 又有豁免，属重复处置"
                f"（规则 {rule_id}）"
            )
    return errors


def _validate_pending_blocks_high_risk(
    rule: dict, artifacts: dict
) -> list[str]:
    if _coverage_ledger(artifacts) is None:
        return []
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for obligation in _obligations(artifacts):
        risk = str(obligation.get("risk_level") or "").upper()
        if risk not in _HIGH_RISK:
            continue
        status = obligation.get("status")
        if status in {"pending", "not_applicable_proposed"}:
            errors.append(
                f"{_obligation_id(obligation)}：{risk} 风险义务不得停留在"
                f" {status}（规则 {rule_id}）"
            )
    return errors


def _waiver_approved(waiver: dict) -> bool:
    approved_by = waiver.get("approved_by")
    return (
        isinstance(approved_by, list)
        and len(approved_by) > 0
        and all(isinstance(item, str) and item for item in approved_by)
        and bool(waiver.get("residual_risk_owner"))
        and bool(waiver.get("expires_at"))
    )


def _validate_waiver_approved_for_na(
    rule: dict, artifacts: dict
) -> list[str]:
    if _coverage_ledger(artifacts) is None:
        return []
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    waivers = {
        str(row.get("obligation_id")): row
        for row in _waivers(artifacts)
        if row.get("obligation_id")
    }
    dispositions = {
        str(row.get("obligation_id")): row
        for row in _dispositions(artifacts)
        if row.get("obligation_id")
    }
    for obligation in _obligations(artifacts):
        obligation_id = _obligation_id(obligation)
        status = obligation.get("status")
        risk = str(obligation.get("risk_level") or "").upper()
        if status == "not_applicable_proposed":
            errors.append(
                f"{obligation_id}：N/A 尚未批准（规则 {rule_id}）"
            )
        elif status == "not_applicable":
            if risk in _HIGH_RISK:
                waiver = waivers.get(obligation_id)
                if waiver is None or not _waiver_approved(waiver):
                    errors.append(
                        f"{obligation_id}：{risk} N/A 缺少已批准的人工豁免"
                        f"（规则 {rule_id}）"
                    )
            else:
                disposition = dispositions.get(obligation_id)
                if (
                    disposition is None
                    or disposition.get("requested_disposition")
                    != "not_applicable"
                    or not disposition.get("rationale")
                ):
                    errors.append(
                        f"{obligation_id}：N/A 缺少评审员确认的处置理由"
                        f"（规则 {rule_id}）"
                    )
        elif status == "waived":
            waiver = waivers.get(obligation_id)
            if waiver is None or not _waiver_approved(waiver):
                errors.append(
                    f"{obligation_id}：waived 义务缺少已批准的豁免"
                    f"（规则 {rule_id}）"
                )
    return errors


def _validate_reviewer_obligations_addressed(
    rule: dict, artifacts: dict
) -> list[str]:
    if _coverage_ledger(artifacts) is None:
        return []
    rule_id = rule.get("id", "<unknown>")
    by_id = {
        _obligation_id(obligation): obligation
        for obligation in _obligations(artifacts)
    }
    errors: list[str] = []
    for review in _review_obligations(artifacts):
        obligation_id = str(review.get("obligation_id") or "<unknown>")
        obligation = by_id.get(obligation_id)
        if obligation is None:
            errors.append(
                f"{obligation_id}：评审员义务未合并入台账"
                f"（规则 {rule_id}）"
            )
        elif obligation.get("status") not in _TERMINAL_STATUSES:
            errors.append(
                f"{obligation_id}：评审员义务未处置"
                f"（status={obligation.get('status')!r}，规则 {rule_id}）"
            )
    for obligation in _obligations(artifacts):
        if obligation.get("family") != "reviewer":
            continue
        if obligation.get("status") not in _TERMINAL_STATUSES:
            errors.append(
                f"{_obligation_id(obligation)}：评审员义务未处置"
                f"（status={obligation.get('status')!r}，规则 {rule_id}）"
            )
    return errors


def _validate_coverage_targets_declared(
    rule: dict, artifacts: dict
) -> list[str]:
    if _coverage_ledger(artifacts) is None:
        return []
    rule_id = rule.get("id", "<unknown>")
    strategy = artifacts.get("strategy_ir")
    if not isinstance(strategy, dict):
        return [f"缺少 strategy_ir，无法校验 coverage_targets（规则 {rule_id}）"]

    tiers_by_family: dict[str, set[str]] = {}
    for obligation in _obligations(artifacts):
        family = str(obligation.get("family") or "")
        if not family:
            continue
        risk = str(obligation.get("risk_level") or "").upper()
        tiers = tiers_by_family.setdefault(family, set())
        if risk:
            tiers.add(risk)

    targets = strategy.get("coverage_targets")
    targets = targets if isinstance(targets, dict) else {}
    nested = targets.get("families")
    nested = nested if isinstance(nested, dict) else {}
    if not targets and not tiers_by_family:
        return [f"strategy_ir.coverage_targets 未声明（规则 {rule_id}）"]

    errors: list[str] = []
    for family, tiers in sorted(tiers_by_family.items()):
        declaration = targets.get(family, nested.get(family))
        if declaration is None:
            errors.append(
                f"{family}：coverage_targets 未声明 family 目标"
                f"（规则 {rule_id}）"
            )
            continue
        if isinstance(declaration, dict) and tiers:
            declared = {str(key).upper() for key in declaration}
            missing = tiers - declared
            if missing and not ({"ALL", "DEFAULT", "*"} & declared):
                errors.append(
                    f"{family}：coverage_targets 缺少风险层 "
                    f"{sorted(missing)}（规则 {rule_id}）"
                )

    # 全局风险层目标：risk_tiers 声明或各 family 声明里出现即可。
    global_tiers = targets.get("risk_tiers") or targets.get("tiers")
    declared_globally = (
        {str(key).upper() for key in global_tiers}
        if isinstance(global_tiers, dict) else set()
    )
    for family, tiers in sorted(tiers_by_family.items()):
        declaration = targets.get(family, nested.get(family))
        declared_here = (
            {str(key).upper() for key in declaration}
            if isinstance(declaration, dict) else set()
        )
        for tier in sorted(tiers):
            if tier in declared_globally or tier in declared_here:
                continue
            errors.append(
                f"{family}：coverage_targets 缺少 {tier} 风险层目标"
                f"（规则 {rule_id}）"
            )
    return errors


# ---------------------------------------------------------------------------
# 用例质量、可追溯性与治理校验器（QA-CASE / QA-TRACE / QA-GOV）
# ---------------------------------------------------------------------------

# spec §9.4 的禁用模糊词。
_VAGUE_TERMS = (
    "适当", "合适", "正常", "若干", "合理", "有效数据", "一些", "等等",
    "视情况", "按需", "appropriate", "suitable", "valid data", "some",
    "etc.", "as needed",
)
_PRECONDITION_VAGUE_TERMS = _VAGUE_TERMS + ("已准备好", "准备好", "就绪")
_VAGUE_EXPECTED_RESULTS = {
    "正常", "正常工作", "系统正常工作", "工作正常", "成功", "执行成功",
    "ok", "works", "success",
}
_CONCRETE_TOKEN = re.compile(
    r"\d"
    r"|[\"'“”「」『』`][^\"'“”「」『』`]+[\"'“”「」『』`]"
    r"|\b[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)+\b"
    r"|[<>=!]=?"
)
_NINE_CRITERIA = (
    "correctness", "feasibility", "necessity", "understandability",
    "traceability", "consistency", "precision", "completeness",
    "conciseness",
)
_WAIVER_REQUIRED_FIELDS = (
    "waiver_id", "obligation_id", "risk_level", "reason_code", "rationale",
    "residual_risk", "residual_risk_owner", "compensating_verification",
    "remediation_plan", "approved_by", "approved_at", "expires_at",
    "ledger_digest", "signature",
)
_COMPENSATING_VERIFICATION_TYPES = {
    "contract_test", "monitoring_alert", "manual_verification",
    "staged_rollout", "rollback_plan",
}
_DESIGNER_FIELDS = ("designed_by", "designer", "author", "created_by")


def _case_rows(artifacts: dict) -> list[dict]:
    return _rows(artifacts, "test_case_ir", "test_cases")


def _case_label(case: dict) -> str:
    return str(case.get("case_id") or "<unknown>")


RECOGNIZED_COVERAGE_PROFILES = frozenset({"legacy", "obligation-v1"})


def _coverage_profile(artifacts: dict) -> str | None:
    """读取 coverage_profile，兼容直接字段与 run 产物包裹。"""
    value = artifacts.get("coverage_profile")
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        profile = value.get("coverage_profile") or value.get("profile")
        if isinstance(profile, str):
            return profile
    for key in ("run", "run_manifest", "run_json", "run_metadata"):
        row = artifacts.get(key)
        if isinstance(row, dict):
            profile = row.get("coverage_profile")
            if isinstance(profile, str):
                return profile
    return None


def _quality_legacy(artifacts: dict) -> bool:
    """依赖 v2 字段的质量/追溯规则在 legacy 运行时跳过。

    只有显式 ``coverage_profile: legacy``，或完全没有 profile 且测试用例不是
    ``2.0`` 时才跳过。显式 ``obligation-v1`` 即使测试用例仍是 schema 1.0（迁移
    过渡态）也运行 v2 规则，让迁移缺口成为阻塞。未知 profile 一律不当作
    legacy（fail closed），从而继续执行业务质量规则。
    """
    profile = _coverage_profile(artifacts)
    if profile == "legacy":
        return True
    if profile is not None:
        return False
    test_case_ir = artifacts.get("test_case_ir")
    if not isinstance(test_case_ir, dict):
        return True
    version = test_case_ir.get("schema_version")
    return version is None or str(version) != "2.0"


def _banned_hits(text: object, terms: tuple[str, ...] = _VAGUE_TERMS) -> list[str]:
    lowered = str(text).lower()
    hits: list[str] = []
    for term in terms:
        needle = term.lower()
        if not needle:
            continue
        if needle.isascii():
            pattern = r"(?<![a-z])" + re.escape(needle) + r"(?![a-z])"
            if re.search(pattern, lowered):
                hits.append(term)
        elif needle in lowered:
            hits.append(term)
    return hits


def _has_concrete_token(text: object) -> bool:
    return _CONCRETE_TOKEN.search(str(text)) is not None


def _is_vague_text(
    text: object, terms: tuple[str, ...] = _VAGUE_TERMS
) -> bool:
    """命中模糊词且同一字符串没有具体值/引用时视为无依据。"""
    return bool(_banned_hits(text, terms)) and not _has_concrete_token(text)


def _is_unverifiable_result(text: object) -> bool:
    stripped = re.sub(r"[\s。.!！;；]+$", "", str(text)).strip().lower()
    if stripped in _VAGUE_EXPECTED_RESULTS:
        return True
    return _is_vague_text(text)


def _value_is_specific(value: object) -> bool:
    if value is None:
        # 显式 None 是空值/缺失输入用例的具体输入，不是“没填”。
        return True
    if isinstance(value, bool):
        return True
    if isinstance(value, (int, float)):
        return True
    if isinstance(value, str):
        return bool(value.strip()) and not _is_vague_text(value)
    if isinstance(value, (list, dict, tuple)):
        if not value:
            return False
        return not _is_vague_text(
            json.dumps(value, ensure_ascii=False, default=str)
        )
    return False


def _row_is_specific(row: dict) -> bool:
    return any(_value_is_specific(value) for value in row.values())


def _iter_string_values(value: object) -> list[str]:
    """递归收集值中的字符串，用于禁用词命中判断。"""
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        collected: list[str] = []
        for item in value.values():
            collected.extend(_iter_string_values(item))
        return collected
    if isinstance(value, (list, tuple)):
        collected = []
        for item in value:
            collected.extend(_iter_string_values(item))
        return collected
    return []


def _expected_list(value: object) -> list:
    return value if isinstance(value, list) else []


# -- QA-CASE-101..112 --------------------------------------------------------


def _validate_iso29119_fields_present(
    rule: dict, artifacts: dict
) -> list[str]:
    if _quality_legacy(artifacts):
        return []
    rule_id = rule.get("id", "<unknown>")
    fields = (
        "case_id", "objective", "preconditions", "test_data", "steps",
        "expected_results", "postconditions", "environment",
        "pass_fail_criteria", "priority", "requirement_ids", "source_refs",
    )
    errors: list[str] = []
    for case in _case_rows(artifacts):
        for field in fields:
            if not _non_empty(case.get(field)):
                errors.append(
                    f"{_case_label(case)}：ISO 29119-3 字段缺少 {field}"
                    f"（规则 {rule_id}）"
                )
    return errors


def _validate_objective_traceable(
    rule: dict, artifacts: dict
) -> list[str]:
    if _quality_legacy(artifacts):
        return []
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for case in _case_rows(artifacts):
        objective = str(case.get("objective") or "")
        traceable = any(
            _expected_list(case.get(field))
            for field in (
                "requirement_ids", "rule_ids", "test_point_ids",
                "coverage_obligation_ids", "source_refs",
            )
        )
        if not objective:
            errors.append(
                f"{_case_label(case)}：缺少 objective（规则 {rule_id}）"
            )
        elif not traceable:
            errors.append(
                f"{_case_label(case)}：objective 未关联需求/规则/义务/来源"
                f"（规则 {rule_id}）"
            )
    return errors


def _validate_precision_no_vague_terms(
    rule: dict, artifacts: dict
) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for case in _case_rows(artifacts):
        case_id = _case_label(case)
        for index, step in enumerate(_expected_list(case.get("steps"))):
            hits = _banned_hits(step)
            if hits and not _has_concrete_token(step):
                errors.append(
                    f"{case_id}：步骤 {index + 1} 含无依据模糊词 "
                    f"{hits[0]!r}（规则 {rule_id}）"
                )
        for index, result in enumerate(
            _expected_list(case.get("expected_results"))
        ):
            hits = _banned_hits(result)
            if hits and not _has_concrete_token(result):
                errors.append(
                    f"{case_id}：预期结果 {index + 1} 含无依据模糊词 "
                    f"{hits[0]!r}（规则 {rule_id}）"
                )
        for index, row in enumerate(_expected_list(case.get("test_data"))):
            if not isinstance(row, dict):
                continue
            hits: list[str] = []
            for text in _iter_string_values(row):
                hits.extend(_banned_hits(text))
            # 具体性只看值本身；json.dumps 的结构引号不能算作具体值。
            if hits and not _row_is_specific(row):
                errors.append(
                    f"{case_id}：test_data {index + 1} 含无依据模糊词 "
                    f"{hits[0]!r}（规则 {rule_id}）"
                )
    return errors


def _validate_expected_results_verifiable(
    rule: dict, artifacts: dict
) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for case in _case_rows(artifacts):
        results = _expected_list(case.get("expected_results"))
        if not results:
            errors.append(
                f"{_case_label(case)}：缺少 expected_results"
                f"（规则 {rule_id}）"
            )
            continue
        for index, result in enumerate(results):
            if not str(result).strip() or _is_unverifiable_result(result):
                errors.append(
                    f"{_case_label(case)}：预期结果 {index + 1} 不可判定"
                    f"（规则 {rule_id}）"
                )
    return errors


def _validate_test_data_specific(
    rule: dict, artifacts: dict
) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for case in _case_rows(artifacts):
        rows = _expected_list(case.get("test_data"))
        if not rows:
            errors.append(
                f"{_case_label(case)}：缺少 test_data（规则 {rule_id}）"
            )
            continue
        if not any(
            isinstance(row, dict) and row and _row_is_specific(row)
            for row in rows
        ):
            errors.append(
                f"{_case_label(case)}：test_data 缺少具体值"
                f"（规则 {rule_id}）"
            )
    return errors


def _validate_preconditions_sufficient(
    rule: dict, artifacts: dict
) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for case in _case_rows(artifacts):
        preconditions = _expected_list(case.get("preconditions"))
        if not preconditions:
            errors.append(
                f"{_case_label(case)}：缺少 preconditions"
                f"（规则 {rule_id}）"
            )
            continue
        for index, text in enumerate(preconditions):
            if not str(text).strip() or _is_vague_text(
                text, _PRECONDITION_VAGUE_TERMS
            ):
                errors.append(
                    f"{_case_label(case)}：前置条件 {index + 1} 不充分"
                    f"（规则 {rule_id}）"
                )
    return errors


def _validate_environment_present(
    rule: dict, artifacts: dict
) -> list[str]:
    if _quality_legacy(artifacts):
        return []
    rule_id = rule.get("id", "<unknown>")
    return [
        f"{_case_label(case)}：缺少 environment（规则 {rule_id}）"
        for case in _case_rows(artifacts)
        if not _expected_list(case.get("environment"))
    ]


def _validate_postconditions_present(
    rule: dict, artifacts: dict
) -> list[str]:
    if _quality_legacy(artifacts):
        return []
    rule_id = rule.get("id", "<unknown>")
    return [
        f"{_case_label(case)}：缺少 postconditions（规则 {rule_id}）"
        for case in _case_rows(artifacts)
        if not _expected_list(case.get("postconditions"))
    ]


def _validate_pass_fail_criteria_present(
    rule: dict, artifacts: dict
) -> list[str]:
    if _quality_legacy(artifacts):
        return []
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for case in _case_rows(artifacts):
        criteria = _expected_list(case.get("pass_fail_criteria"))
        if not criteria:
            errors.append(
                f"{_case_label(case)}：缺少 pass_fail_criteria"
                f"（规则 {rule_id}）"
            )
            continue
        if any(not str(item).strip() for item in criteria):
            errors.append(
                f"{_case_label(case)}：pass_fail_criteria 含空项"
                f"（规则 {rule_id}）"
            )
    return errors


def compute_case_intent_hash(case: dict) -> str:
    """按 spec §9.3.2 委托覆盖模块计算用例意图哈希。"""
    return compute_intent_hash(case)


def _validate_case_intent_unique(
    rule: dict, artifacts: dict
) -> list[str]:
    # 意图哈希包含 v2 的 coverage_obligation_ids；legacy 空字段会造成假重复。
    if _quality_legacy(artifacts):
        return []
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    seen: dict[str, str] = {}
    for case in _case_rows(artifacts):
        case_id = _case_label(case)
        intent_hash = compute_case_intent_hash(case)
        declared = case.get("intent_hash")
        if isinstance(declared, str) and declared and declared != intent_hash:
            errors.append(
                f"{case_id}：intent_hash 与工具计算不一致"
                f"（规则 {rule_id}）"
            )
        previous = seen.get(intent_hash)
        if previous is not None:
            errors.append(
                f"{case_id}：intent_hash 与 {previous} 重复"
                f"（规则 {rule_id}）"
            )
        else:
            seen[intent_hash] = case_id
    return errors


def _validate_case_conciseness(rule: dict, artifacts: dict) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    threshold = rule.get("max_steps", 15)
    if not isinstance(threshold, int) or isinstance(threshold, bool):
        threshold = 15
    errors: list[str] = []
    for case in _case_rows(artifacts):
        steps = _expected_list(case.get("steps"))
        if len(steps) > threshold:
            errors.append(
                f"{_case_label(case)}：步骤数 {len(steps)} 超过阈值 "
                f"{threshold}（规则 {rule_id}）"
            )
    return errors


def _validate_nine_criteria_self_check(
    rule: dict, artifacts: dict
) -> list[str]:
    if _quality_legacy(artifacts):
        return []
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for case in _case_rows(artifacts):
        self_check = case.get("quality_self_check")
        self_check = self_check if isinstance(self_check, dict) else {}
        for criterion in _NINE_CRITERIA:
            value = self_check.get(criterion)
            status = value.get("status") if isinstance(value, dict) else value
            if status != "pass":
                errors.append(
                    f"{_case_label(case)}：九项自检缺少或未通过 "
                    f"{criterion}（规则 {rule_id}）"
                )
    return errors


# -- QA-TRACE-101..103 -------------------------------------------------------


def _ledger_obligations(artifacts: dict) -> dict[str, dict]:
    return {
        _obligation_id(obligation): obligation
        for obligation in _obligations(artifacts)
    }


def _validate_obligation_traceability(
    rule: dict, artifacts: dict
) -> list[str]:
    if _quality_legacy(artifacts):
        return []
    rule_id = rule.get("id", "<unknown>")
    ledger = artifacts.get("coverage_obligation_ir")
    ledger_present = isinstance(ledger, dict)
    known = _ledger_obligations(artifacts) if ledger_present else {}
    errors: list[str] = []
    referenced: set[str] = set()
    for case in _case_rows(artifacts):
        case_id = _case_label(case)
        ids = _expected_list(case.get("coverage_obligation_ids"))
        ids = [str(item) for item in ids]
        if not ids:
            errors.append(
                f"{case_id}：缺少 coverage_obligation_ids"
                f"（规则 {rule_id}）"
            )
        for obligation_id in ids:
            referenced.add(obligation_id)
            if ledger_present and obligation_id not in known:
                errors.append(
                    f"{case_id}：引用未知义务 {obligation_id}"
                    f"（规则 {rule_id}）"
                )
        for entry in _expected_list(case.get("coverage_evidence")):
            if not isinstance(entry, dict):
                continue
            evidence_id = str(entry.get("obligation_id") or "")
            if not evidence_id:
                errors.append(
                    f"{case_id}：coverage_evidence 缺少 obligation_id"
                    f"（规则 {rule_id}）"
                )
            elif evidence_id not in ids:
                errors.append(
                    f"{case_id}：coverage_evidence 义务 {evidence_id} 未在 "
                    f"coverage_obligation_ids 中声明（规则 {rule_id}）"
                )
    if ledger_present:
        for obligation_id, obligation in known.items():
            if (
                obligation.get("status") == "covered"
                and obligation_id not in referenced
            ):
                errors.append(
                    f"{obligation_id}：covered 义务没有用例追溯"
                    f"（规则 {rule_id}）"
                )
    return errors


def _validate_risk_traceability(rule: dict, artifacts: dict) -> list[str]:
    if _quality_legacy(artifacts):
        return []
    rule_id = rule.get("id", "<unknown>")
    risks = _rows(artifacts, "risk_ir", "risks")
    if not risks:
        return []
    ledger_present = isinstance(
        artifacts.get("coverage_obligation_ir"), dict
    )
    known = _ledger_obligations(artifacts) if ledger_present else {}
    errors: list[str] = []
    for risk in risks:
        risk_id = str(risk.get("id") or "<unknown>")
        ids = _expected_list(risk.get("obligation_ids"))
        ids = [str(item) for item in ids]
        if not ids:
            errors.append(
                f"{risk_id}：风险未关联覆盖义务（规则 {rule_id}）"
            )
            continue
        risk_level = str(risk.get("level") or "").upper()
        for obligation_id in ids:
            if not ledger_present:
                continue
            obligation = known.get(obligation_id)
            if obligation is None:
                errors.append(
                    f"{risk_id}：引用未知义务 {obligation_id}"
                    f"（规则 {rule_id}）"
                )
            elif (
                risk_level in _HIGH_RISK
                and obligation.get("status") not in _TERMINAL_STATUSES
            ):
                errors.append(
                    f"{risk_id}：{risk_level} 风险义务 {obligation_id} 未闭环"
                    f"（规则 {rule_id}）"
                )
    return errors


def _validate_coverage_evidence_source_refs(
    rule: dict, artifacts: dict
) -> list[str]:
    if _quality_legacy(artifacts):
        return []
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for case in _case_rows(artifacts):
        case_id = _case_label(case)
        for entry in _expected_list(case.get("coverage_evidence")):
            if not isinstance(entry, dict):
                continue
            obligation_id = str(entry.get("obligation_id") or "")
            refs = entry.get("source_refs")
            has_refs = (
                isinstance(refs, list)
                and any(str(item).strip() for item in refs if item)
            ) or any(
                isinstance(entry.get(key), str) and entry.get(key).strip()
                for key in ("source_ref", "evidence_ref")
            )
            if not has_refs:
                errors.append(
                    f"{case_id}：coverage_evidence {obligation_id or '<unknown>'} "
                    f"缺少 source_refs（规则 {rule_id}）"
                )
    return errors


# -- QA-GOV-001..009 ---------------------------------------------------------


def _resolve_rules_root(rule: dict) -> Path:
    root = Path(str(rule.get("rules_root") or "rules"))
    if not root.is_absolute() and not root.exists():
        candidate = Path(__file__).resolve().parents[2] / root
        if candidate.exists():
            return candidate
    return root


def _validate_mandatory_rule_not_disabled(
    rule: dict, artifacts: dict
) -> list[str]:
    root = _resolve_rules_root(rule)
    if not root.exists():
        return []
    if root.is_file():
        paths = [root]
    else:
        paths = sorted(root.rglob("*.yaml")) + sorted(root.rglob("*.yml"))
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for path in paths:
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
        except (OSError, yaml.YAMLError):
            continue
        if not isinstance(data, dict):
            continue
        if data.get("type") == "mandatory" and data.get("enabled") is False:
            errors.append(
                f"{data.get('id') or path}：强制规则被禁用（文件 {path}，"
                f"规则 {rule_id}）"
            )
    return errors


def _waiver_label(item: dict, index: int = 0) -> str:
    return str(
        item.get("waiver_id")
        or item.get("obligation_id")
        or f"<waiver-{index}>"
    )


def _validate_waiver_signature_valid(
    rule: dict, artifacts: dict
) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for index, waiver in enumerate(_waivers(artifacts)):
        label = _waiver_label(waiver, index)
        for field in _WAIVER_REQUIRED_FIELDS:
            if not _non_empty(waiver.get(field)):
                errors.append(
                    f"{label}：豁免缺少 {field}（规则 {rule_id}）"
                )
        signature = waiver.get("signature")
        if isinstance(signature, str) and signature:
            # 最终密码学验签由 Task 12 的 waiver 模块负责；此处做结构格式检查。
            if re.fullmatch(r"hmac-sha256:[0-9a-fA-F]+", signature) is None:
                errors.append(
                    f"{label}：豁免签名格式无效（规则 {rule_id}）"
                )
        approved_by = waiver.get("approved_by")
        if isinstance(approved_by, list) and any(
            not isinstance(item, str) or not item.strip()
            for item in approved_by
        ):
            errors.append(
                f"{label}：approved_by 含空值（规则 {rule_id}）"
            )
    return errors


def _validate_schema_version_profile(
    rule: dict, artifacts: dict
) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    profile = _coverage_profile(artifacts)
    if profile is None:
        return []
    if profile not in RECOGNIZED_COVERAGE_PROFILES:
        return [f"未知 coverage_profile={profile!r}（规则 {rule_id}）"]
    test_case_ir = artifacts.get("test_case_ir")
    if not isinstance(test_case_ir, dict):
        return []
    version = test_case_ir.get("schema_version")
    if version is None:
        return []
    version = str(version)
    if profile == "legacy":
        # 唯一例外不存在：legacy 运行不得声称 2.0 用例 schema。
        if version == "2.0":
            return [
                f"coverage_profile=legacy 与 test_case_ir.schema_version=2.0 "
                f"不一致（规则 {rule_id}）"
            ]
        return []
    if profile == "obligation-v1":
        has_ledger = isinstance(
            artifacts.get("coverage_obligation_ir"), dict
        )
        if not has_ledger:
            return [
                f"coverage_profile=obligation-v1 但缺少 "
                f"coverage_obligation_ir 台账（规则 {rule_id}）"
            ]
        # 迁移过渡态：schema 1.0 可以接受，只要有台账承接 pending 义务。
        if version in {"1.0", "2.0"}:
            return []
        return [
            f"coverage_profile=obligation-v1 与未知 "
            f"test_case_ir.schema_version={version} 不一致"
            f"（规则 {rule_id}）"
        ]
    return []


def _validate_waiver_requires_residual_owner(
    rule: dict, artifacts: dict
) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for index, waiver in enumerate(_waivers(artifacts)):
        label = _waiver_label(waiver, index)
        if not _non_empty(waiver.get("residual_risk_owner")):
            errors.append(
                f"{label}：豁免缺少 residual_risk_owner（规则 {rule_id}）"
            )
        if not _non_empty(waiver.get("residual_risk")):
            errors.append(
                f"{label}：豁免缺少 residual_risk（规则 {rule_id}）"
            )
    return errors


def _validate_waiver_requires_compensating_verification(
    rule: dict, artifacts: dict
) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for index, waiver in enumerate(_waivers(artifacts)):
        label = _waiver_label(waiver, index)
        entries = waiver.get("compensating_verification")
        if not isinstance(entries, list) or not entries:
            errors.append(
                f"{label}：豁免缺少 compensating_verification"
                f"（规则 {rule_id}）"
            )
            continue
        for entry in entries:
            if not isinstance(entry, dict):
                errors.append(
                    f"{label}：compensating_verification 项不是对象"
                    f"（规则 {rule_id}）"
                )
                continue
            if entry.get("type") not in _COMPENSATING_VERIFICATION_TYPES:
                errors.append(
                    f"{label}：补偿性验证类型非法 {entry.get('type')!r}"
                    f"（规则 {rule_id}）"
                )
            if not str(entry.get("description") or "").strip():
                errors.append(
                    f"{label}：补偿性验证缺少 description"
                    f"（规则 {rule_id}）"
                )
            if not (
                str(entry.get("evidence_ref") or "").strip()
                or str(entry.get("schedule") or "").strip()
            ):
                errors.append(
                    f"{label}：补偿性验证缺少 evidence_ref 或 schedule"
                    f"（规则 {rule_id}）"
                )
    return errors


def _validate_critical_waiver_two_approvers(
    rule: dict, artifacts: dict
) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for index, waiver in enumerate(_waivers(artifacts)):
        if str(waiver.get("risk_level") or "").upper() != "CRITICAL":
            continue
        label = _waiver_label(waiver, index)
        approved_by = waiver.get("approved_by")
        approvers = [
            item for item in approved_by
            if isinstance(item, str) and item.strip()
        ] if isinstance(approved_by, list) else []
        if len(approvers) < 2:
            errors.append(
                f"{label}：CRITICAL 豁免需要至少两名批准人"
                f"（规则 {rule_id}）"
            )
        elif len(set(approvers)) != len(approvers):
            errors.append(
                f"{label}：CRITICAL 豁免批准人必须互不相同"
                f"（规则 {rule_id}）"
            )
    return errors


def _parse_timestamp(value: object) -> datetime | None:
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
    return parsed.astimezone(timezone.utc)


def _reference_now(rule: dict, artifacts: dict) -> datetime:
    for candidate in (rule.get("now"), artifacts.get("now")):
        parsed = _parse_timestamp(candidate)
        if parsed is not None:
            return parsed
    return datetime.now(timezone.utc)


def _validate_waiver_not_expired(rule: dict, artifacts: dict) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    now = _reference_now(rule, artifacts)
    errors: list[str] = []
    for index, waiver in enumerate(_waivers(artifacts)):
        label = _waiver_label(waiver, index)
        expires_at = _parse_timestamp(waiver.get("expires_at"))
        if expires_at is None:
            errors.append(
                f"{label}：豁免缺少可解析的 expires_at（规则 {rule_id}）"
            )
        elif expires_at <= now:
            errors.append(
                f"{label}：豁免已过期（规则 {rule_id}）"
            )
    return errors


def _validate_waiver_digest_matches(
    rule: dict, artifacts: dict
) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    ledger = artifacts.get("coverage_obligation_ir")
    ledger = ledger if isinstance(ledger, dict) else {}
    current = ledger.get("ledger_digest") or ledger.get("digest")
    errors: list[str] = []
    for index, waiver in enumerate(_waivers(artifacts)):
        label = _waiver_label(waiver, index)
        digest = waiver.get("ledger_digest")
        if not isinstance(digest, str) or not digest.strip():
            errors.append(
                f"{label}：豁免缺少 ledger_digest（规则 {rule_id}）"
            )
        elif (
            isinstance(current, str) and current.strip()
            and current != digest
        ):
            errors.append(
                f"{label}：豁免 ledger_digest 与当前台账不一致"
                f"（规则 {rule_id}）"
            )
    return errors


def _designers_for_waiver(artifacts: dict, waiver: dict) -> set[str]:
    designers: set[str] = set()
    for field in _DESIGNER_FIELDS:
        value = waiver.get(field)
        if isinstance(value, str) and value.strip():
            designers.add(value)
        elif isinstance(value, list):
            designers.update(
                item for item in value
                if isinstance(item, str) and item.strip()
            )
    obligation_id = str(waiver.get("obligation_id") or "")
    if not obligation_id:
        return designers
    for case in _case_rows(artifacts):
        ids = {
            str(item)
            for item in _expected_list(case.get("coverage_obligation_ids"))
        }
        if obligation_id not in ids:
            continue
        for field in _DESIGNER_FIELDS:
            value = case.get(field)
            if isinstance(value, str) and value.strip():
                designers.add(value)
    return designers


def _validate_waiver_separation_of_duties(
    rule: dict, artifacts: dict
) -> list[str]:
    rule_id = rule.get("id", "<unknown>")
    errors: list[str] = []
    for index, waiver in enumerate(_waivers(artifacts)):
        label = _waiver_label(waiver, index)
        approved_by = waiver.get("approved_by")
        approvers = {
            item for item in approved_by
            if isinstance(item, str) and item.strip()
        } if isinstance(approved_by, list) else set()
        owner = waiver.get("residual_risk_owner")
        if isinstance(owner, str) and owner.strip() and owner in approvers:
            errors.append(
                f"{label}：批准人不能同时是 residual_risk_owner"
                f"（规则 {rule_id}）"
            )
        conflict = approvers & _designers_for_waiver(artifacts, waiver)
        if conflict:
            errors.append(
                f"{label}：批准人不能同时是用例/义务设计者 "
                f"{sorted(conflict)}（规则 {rule_id}）"
            )
    return errors


VALIDATORS = {
    "requirement_source_refs_non_empty": _validate_requirement_source_refs,
    "business_rule_source_refs_non_empty": _validate_business_rule_source_refs,
    "case_expected_results_non_empty": _validate_case_expected_results,
    "boundary_point_exists_for_boundary_requirement": (
        _validate_boundary_point_exists
    ),
    "forbidden_terms_absent": _validate_forbidden_terms,
    "obligation_all_dispositioned": _validate_obligation_all_dispositioned,
    "covered_obligation_has_evidence": (
        _validate_covered_obligation_has_evidence
    ),
    "risk_obligation_status_complete": (
        _validate_risk_obligation_status_complete
    ),
    "boundary_coverage_complete": _validate_boundary_coverage_complete,
    "decision_rule_coverage_complete": (
        _validate_decision_rule_coverage_complete
    ),
    "state_transition_coverage_complete": (
        _validate_state_transition_coverage_complete
    ),
    "permission_matrix_coverage_complete": (
        _validate_permission_matrix_coverage_complete
    ),
    "data_lifecycle_coverage_complete": (
        _validate_data_lifecycle_coverage_complete
    ),
    "interface_operation_coverage_complete": (
        _validate_interface_operation_coverage_complete
    ),
    "exception_coverage_complete": _validate_exception_coverage_complete,
    "combinatorial_strength_met": _validate_combinatorial_strength_met,
    "no_duplicate_obligation_disposition": (
        _validate_no_duplicate_obligation_disposition
    ),
    "pending_blocks_high_risk": _validate_pending_blocks_high_risk,
    "waiver_approved_for_na": _validate_waiver_approved_for_na,
    "reviewer_obligations_addressed": _validate_reviewer_obligations_addressed,
    "coverage_targets_declared": _validate_coverage_targets_declared,
    # QA-CASE-101..112
    "iso29119_fields_present": _validate_iso29119_fields_present,
    "objective_traceable": _validate_objective_traceable,
    "precision_no_vague_terms": _validate_precision_no_vague_terms,
    "expected_results_verifiable": _validate_expected_results_verifiable,
    "test_data_specific": _validate_test_data_specific,
    "preconditions_sufficient": _validate_preconditions_sufficient,
    "environment_present": _validate_environment_present,
    "postconditions_present": _validate_postconditions_present,
    "pass_fail_criteria_present": _validate_pass_fail_criteria_present,
    "case_intent_unique": _validate_case_intent_unique,
    "case_conciseness": _validate_case_conciseness,
    "nine_criteria_self_check": _validate_nine_criteria_self_check,
    # QA-TRACE-101..103
    "obligation_traceability": _validate_obligation_traceability,
    "risk_traceability": _validate_risk_traceability,
    "coverage_evidence_source_refs": _validate_coverage_evidence_source_refs,
    # QA-GOV-001..009
    "mandatory_rule_not_disabled": _validate_mandatory_rule_not_disabled,
    "waiver_signature_valid": _validate_waiver_signature_valid,
    "schema_version_profile": _validate_schema_version_profile,
    "waiver_requires_residual_owner": (
        _validate_waiver_requires_residual_owner
    ),
    "waiver_requires_compensating_verification": (
        _validate_waiver_requires_compensating_verification
    ),
    "critical_waiver_two_approvers": _validate_critical_waiver_two_approvers,
    "waiver_not_expired": _validate_waiver_not_expired,
    "waiver_digest_matches": _validate_waiver_digest_matches,
    "waiver_separation_of_duties": _validate_waiver_separation_of_duties,
}


def check_rule_compliance(rule: dict, artifacts: dict) -> list[str]:
    """按 VALIDATORS 分发表执行规则校验；未知 validation fail closed。"""
    errors: list[str] = []
    artifacts = artifacts if isinstance(artifacts, dict) else {}
    validations = rule.get("validation", []) or []
    if isinstance(validations, str):
        validations = [validations]
    for validation in validations:
        validator = VALIDATORS.get(validation)
        if validator is None:
            errors.append(
                f"规则 {rule.get('id')}：未知 validation {validation!r}"
            )
            continue
        errors.extend(validator(rule, artifacts))
    return errors
