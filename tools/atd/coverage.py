"""覆盖项目录加载、校验、适用谓词与义务生成。"""
from __future__ import annotations

import hashlib
import itertools
import json
import math
from pathlib import Path
from typing import Any, Callable, Iterable

import yaml

RISK_TIER_KEYS = ("CRITICAL", "HIGH", "MEDIUM", "LOW")


def _dicts(value: Any) -> list[dict]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _requirements(artifacts: dict, target: dict | None = None) -> list[dict]:
    requirement_ir = artifacts.get("requirement_ir") if isinstance(artifacts, dict) else None
    requirements = _dicts(requirement_ir.get("requirements")) if isinstance(requirement_ir, dict) else []
    if isinstance(target, dict) and target.get("id"):
        requirements = [target, *requirements]
    return requirements


def _rules(artifacts: dict) -> list[dict]:
    rule_ir = artifacts.get("business_rule_ir") if isinstance(artifacts, dict) else None
    return _dicts(rule_ir.get("rules")) if isinstance(rule_ir, dict) else []


def _models(artifacts: dict) -> list[dict]:
    model_ir = artifacts.get("test_model_ir") if isinstance(artifacts, dict) else None
    return _dicts(model_ir.get("models")) if isinstance(model_ir, dict) else []


def _interfaces(artifacts: dict) -> list[dict]:
    interface_ir = artifacts.get("interface_ir") if isinstance(artifacts, dict) else None
    return _dicts(interface_ir.get("interfaces")) if isinstance(interface_ir, dict) else []


def _has_any_key(value: dict, keys: tuple[str, ...]) -> bool:
    # Presence matters, not truthiness: legitimate zero-valued boundaries
    # (min: 0, minimum: 0, minLength: 0) must count as present.
    return any(value.get(key) not in (None, "", [], {}) for key in keys)


def _predicate_always(artifacts: dict, target: dict) -> bool:
    return True


def _predicate_has_ordered_boundary(artifacts: dict, target: dict) -> bool:
    boundary_keys = (
        "min", "max", "length", "min_length", "max_length",
        "minLength", "maxLength", "range", "pattern",
    )
    for requirement in _requirements(artifacts, target):
        if any(_has_any_key(boundary, boundary_keys) for boundary in _dicts(requirement.get("boundaries"))):
            return True
    for interface in _interfaces(artifacts):
        for parameter in _dicts(interface.get("parameters")):
            if _has_any_key(parameter, boundary_keys):
                return True
            schema = parameter.get("schema")
            if isinstance(schema, dict) and _has_any_key(
                schema, ("minimum", "maximum", "minLength", "maxLength", "pattern")
            ):
                return True
    return False


def _boundary_has_length(boundary: dict) -> bool:
    if _has_any_key(boundary, ("min_length", "max_length", "minLength", "maxLength")):
        return True
    value_type = str(boundary.get("value_type") or "").lower()
    return value_type in {"string", "text"} and _has_any_key(
        boundary, ("length", "min_length", "max_length", "minLength", "maxLength")
    )


def _boundary_has_decimal(boundary: dict) -> bool:
    if _has_any_key(boundary, ("precision",)):
        return True
    value_type = str(boundary.get("value_type") or "").lower()
    return value_type in {"decimal", "money", "currency"}


def _predicate_has_length_boundary(artifacts: dict, target: dict) -> bool:
    for requirement in _requirements(artifacts, target):
        for boundary in _dicts(requirement.get("boundaries")):
            if _boundary_has_length(boundary):
                return True
    return False


def _predicate_has_decimal_boundary(artifacts: dict, target: dict) -> bool:
    for requirement in _requirements(artifacts, target):
        for boundary in _dicts(requirement.get("boundaries")):
            if _boundary_has_decimal(boundary):
                return True
    return False


def _predicate_has_condition_combinations(artifacts: dict, target: dict) -> bool:
    if any(model.get("type") == "decision_table" for model in _models(artifacts)):
        return True
    return any(_has_any_key(rule, ("conditions",)) for rule in _rules(artifacts))


def _predicate_has_state_model(artifacts: dict, target: dict) -> bool:
    if any(model.get("type") == "state_transition" for model in _models(artifacts)):
        return True
    return any(_has_any_key(requirement, ("states",)) for requirement in _requirements(artifacts, target))


def _predicate_has_roles(artifacts: dict, target: dict) -> bool:
    if any(model.get("type") == "role_permission" for model in _models(artifacts)):
        return True
    return any(_has_any_key(requirement, ("roles",)) for requirement in _requirements(artifacts, target))


def _predicate_has_data_entity(artifacts: dict, target: dict) -> bool:
    if any(model.get("type") == "data_relation" for model in _models(artifacts)):
        return True
    return any(
        _has_any_key(requirement, ("data_constraints", "data_entities"))
        for requirement in _requirements(artifacts, target)
    )


def _predicate_has_parameter_model(artifacts: dict, target: dict) -> bool:
    if any(model.get("type") == "parameter_model" for model in _models(artifacts)):
        return True
    for interface in _interfaces(artifacts):
        for parameter in _dicts(interface.get("parameters")):
            if _has_any_key(parameter, ("levels", "enum", "constraints")):
                return True
    return False


def _predicate_has_interface_operation(artifacts: dict, target: dict) -> bool:
    if _interfaces(artifacts):
        return True
    return any(_has_any_key(requirement, ("interfaces",)) for requirement in _requirements(artifacts, target))


def _predicate_has_exception_path(artifacts: dict, target: dict) -> bool:
    if any(_has_any_key(requirement, ("exceptions",)) for requirement in _requirements(artifacts, target)):
        return True
    return any(_has_any_key(rule, ("exceptions",)) for rule in _rules(artifacts))


def _predicate_has_temporal_field(artifacts: dict, target: dict) -> bool:
    return any(
        _has_any_key(
            requirement,
            ("temporal_fields", "date_fields", "datetime_fields", "expiry_fields", "schedule_fields"),
        )
        for requirement in _requirements(artifacts, target)
    )


def _predicate_has_locale_field(artifacts: dict, target: dict) -> bool:
    return any(
        _has_any_key(requirement, ("locale_fields", "currency_fields", "language_fields"))
        for requirement in _requirements(artifacts, target)
    )


def _predicate_has_file_field(artifacts: dict, target: dict) -> bool:
    return any(
        _has_any_key(requirement, ("file_fields", "upload_fields", "download_fields"))
        for requirement in _requirements(artifacts, target)
    )


def _predicate_has_event_contract(artifacts: dict, target: dict) -> bool:
    if artifacts.get("event_contract_ir") or artifacts.get("event_ir"):
        return True
    return any(_has_any_key(requirement, ("events", "event_contract")) for requirement in _requirements(artifacts, target))


def _predicate_has_nonfunctional(artifacts: dict, target: dict) -> bool:
    return any(requirement.get("type") == "nonfunctional" for requirement in _requirements(artifacts, target))


def _predicate_has_security(artifacts: dict, target: dict) -> bool:
    if any(
        _has_any_key(requirement, ("security", "security_requirements", "sensitive_data"))
        for requirement in _requirements(artifacts, target)
    ):
        return True
    return any(_has_any_key(interface, ("security",)) for interface in _interfaces(artifacts))


def _predicate_has_history(artifacts: dict, target: dict) -> bool:
    for key in ("experience_context", "experience"):
        context = artifacts.get(key)
        if isinstance(context, dict) and _has_any_key(context, ("defect_patterns", "patterns", "lessons")):
            return True
    return False


PREDICATES: dict[str, Callable[[dict, dict], bool]] = {
    "always": _predicate_always,
    "has_ordered_boundary": _predicate_has_ordered_boundary,
    "has_length_boundary": _predicate_has_length_boundary,
    "has_decimal_boundary": _predicate_has_decimal_boundary,
    "has_condition_combinations": _predicate_has_condition_combinations,
    "has_state_model": _predicate_has_state_model,
    "has_roles": _predicate_has_roles,
    "has_data_entity": _predicate_has_data_entity,
    "has_parameter_model": _predicate_has_parameter_model,
    "has_interface_operation": _predicate_has_interface_operation,
    "has_exception_path": _predicate_has_exception_path,
    "has_temporal_field": _predicate_has_temporal_field,
    "has_locale_field": _predicate_has_locale_field,
    "has_file_field": _predicate_has_file_field,
    "has_event_contract": _predicate_has_event_contract,
    "has_nonfunctional": _predicate_has_nonfunctional,
    "has_security": _predicate_has_security,
    "has_history": _predicate_has_history,
}


def _validate_required_evidence(dimension: dict, dimension_id: str, errors: list[str]) -> None:
    evidence = dimension.get("required_evidence")
    if not isinstance(evidence, list) or not evidence:
        errors.append(f"维度 {dimension_id}：required_evidence 必须是非空列表")
        return
    for entry in evidence:
        if isinstance(entry, str):
            if not entry:
                errors.append(f"维度 {dimension_id}：required_evidence 字段名不能为空")
        elif isinstance(entry, dict):
            if not isinstance(entry.get("field"), str) or not entry.get("field"):
                errors.append(f"维度 {dimension_id}：required_evidence 缺少 field")
        else:
            errors.append(f"维度 {dimension_id}：required_evidence 项必须是字符串或对象")


def _validate_risk_tiers(
    dimension: dict,
    dimension_id: str,
    coverage_item_ids: set[str],
    errors: list[str],
) -> None:
    risk_tiers = dimension.get("risk_tiers")
    if not isinstance(risk_tiers, dict) or not risk_tiers:
        errors.append(f"维度 {dimension_id}：risk_tiers 必须是非空对象")
        return
    for tier, value in risk_tiers.items():
        if tier not in RISK_TIER_KEYS:
            errors.append(f"维度 {dimension_id}：非法 risk tier {tier!r}")
            continue
        if value == "all":
            continue
        if not isinstance(value, list):
            errors.append(f"维度 {dimension_id}：risk_tiers[{tier}] 必须是 all 或列表")
            continue
        for item_id in value:
            if not isinstance(item_id, str) or item_id not in coverage_item_ids:
                errors.append(f"维度 {dimension_id}：risk_tiers[{tier}] 引用未知覆盖项 {item_id!r}")


def _validate_dimension(dimension: dict, family_id: str, seen: set[str], errors: list[str]) -> None:
    if not isinstance(dimension, dict):
        errors.append(f"family {family_id}：dimension 必须是对象")
        return
    dimension_id = dimension.get("id")
    if not isinstance(dimension_id, str) or not dimension_id:
        errors.append(f"family {family_id}：dimension 缺少 id")
        return
    if dimension_id in seen:
        errors.append(f"family {family_id}：dimension ID 重复 {dimension_id}")
        return
    seen.add(dimension_id)

    for field in ("technique",):
        if not isinstance(dimension.get(field), str) or not dimension.get(field):
            errors.append(f"维度 {dimension_id}：缺少 {field}")
    applies_when = dimension.get("applies_when")
    if not isinstance(applies_when, str) or applies_when not in PREDICATES:
        errors.append(f"维度 {dimension_id}：未知谓词 {applies_when!r}")

    items = dimension.get("coverage_items")
    if not isinstance(items, list) or not items:
        errors.append(f"维度 {dimension_id}：coverage_items 必须是非空列表")
        return
    coverage_item_ids: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            errors.append(f"维度 {dimension_id}：coverage_item 必须是对象")
            continue
        item_id = item.get("id")
        if not isinstance(item_id, str) or not item_id:
            errors.append(f"维度 {dimension_id}：coverage_item 缺少 id")
            continue
        if item_id in coverage_item_ids:
            errors.append(f"维度 {dimension_id}：coverage_item ID 重复 {item_id}")
            continue
        coverage_item_ids.add(item_id)
        if not isinstance(item.get("label"), str) or not item.get("label"):
            errors.append(f"维度 {dimension_id}：coverage_item {item_id} 缺少 label")

    _validate_required_evidence(dimension, dimension_id, errors)
    _validate_risk_tiers(dimension, dimension_id, coverage_item_ids, errors)


def load_catalog_dict(catalog: dict) -> dict:
    """校验目录字典；任何结构或引用问题都以 ValueError 失败关闭。"""
    errors: list[str] = []
    if not isinstance(catalog, dict):
        raise ValueError("目录必须是对象")
    for field in ("catalog_version", "families"):
        if field not in catalog:
            errors.append(f"目录缺少 {field}")
    if catalog.get("catalog_version") is not None and not isinstance(catalog.get("catalog_version"), str):
        errors.append("catalog_version 必须是字符串")

    predicates = catalog.get("predicates")
    if predicates is not None:
        if not isinstance(predicates, dict):
            errors.append("predicates 必须是对象")
        else:
            for name in predicates:
                if name not in PREDICATES:
                    errors.append(f"predicates 声明了未实现的谓词 {name!r}")

    families = catalog.get("families")
    if not isinstance(families, list):
        errors.append("families 必须是列表")
        families = []
    if not families:
        errors.append("families 不能为空")

    seen_families: set[str] = set()
    for family in families:
        if not isinstance(family, dict):
            errors.append("family 必须是对象")
            continue
        family_id = family.get("id")
        if not isinstance(family_id, str) or not family_id:
            errors.append("family 缺少 id")
            continue
        if family_id in seen_families:
            errors.append(f"family ID 重复 {family_id}")
            continue
        seen_families.add(family_id)
        dimensions = family.get("dimensions")
        if not isinstance(dimensions, list) or not dimensions:
            errors.append(f"family {family_id}：dimensions 必须是非空列表")
            continue
        seen_dimensions: set[str] = set()
        for dimension in dimensions:
            _validate_dimension(dimension, family_id, seen_dimensions, errors)

    if errors:
        raise ValueError("目录校验失败：" + "；".join(errors))
    return catalog


def load_catalog(path: Path) -> dict:
    data = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    return load_catalog_dict(data)


def evaluate_predicate(name: str, artifacts: dict, target: dict) -> bool:
    """求值已注册谓词；未知谓词失败关闭。"""
    predicate = PREDICATES.get(name)
    if predicate is None:
        raise ValueError(f"未知谓词 {name!r}")
    return bool(predicate(artifacts, target))


# ---------------------------------------------------------------------------
# 义务生成核心
# ---------------------------------------------------------------------------

PRIORITY_TIERS: dict[str, str] = {
    "P0": "CRITICAL",
    "P1": "HIGH",
    "P2": "MEDIUM",
    "P3": "LOW",
}
TIER_RANK: dict[str, int] = {"LOW": 0, "MEDIUM": 1, "HIGH": 2, "CRITICAL": 3}

_STATUS_ACTIVE = "active"
_STATUS_DEPRECATED = "deprecated"
_STATUS_PENDING = "pending_confirmation"

# required_evidence 字段的默认匹配方式；生成器可以按来源事实升级为 equals。
_FIELD_MATCH_DEFAULTS: dict[str, str] = {
    "requirement_id": "equals",
    "boundary_field": "equals",
    "boundary_value": "equals",
    "condition_values": "equals",
    "from_state": "equals",
    "event": "equals",
    "to_state": "equals",
    "role": "equals",
    "action": "equals",
    "owner": "equals",
    "operation_id": "equals",
    "expected_status": "equals",
    "expected_result": "equals",
    "expected_effect": "equals",
    "test_point_id": "non_empty",
    "input_partition": "non_empty",
    "expected_outcome": "non_empty",
    "expected_action": "non_empty",
    "invalid_input": "non_empty",
    "failure_mode": "non_empty",
    "expected_error": "non_empty",
    "expected_recovery": "non_empty",
    "expected_schema": "non_empty",
    "expected_state": "non_empty",
}


def typed_target_key(target: dict) -> str:
    """为目标实例生成稳定、可区分的键；文档版本/章节不参与。"""
    target = target if isinstance(target, dict) else {}
    target_type = target.get("type") or "target"
    target_id = target.get("id") or ""

    if target_type == "requirement" and target.get("exception") is not None:
        return f"requirement:{target_id}|exception={target['exception']}"

    if target_type == "business_rule":
        parts = [
            f"business_rule:{target_id}",
            f"condition={target.get('condition', 0)}",
        ]
        if target.get("exception") is not None:
            parts.append(f"exception={target['exception']}")
        return "|".join(parts)

    if target_type == "requirement":
        return f"requirement:{target_id}|field={target.get('field', '')}"

    if target_type == "state":
        parts = [f"state:{target_id}"]
        for key in ("from", "to", "event"):
            if key in target:
                value = target[key]
                parts.append(f"{key}={'null' if value is None else value}")
        for key in sorted(
            key for key in target if key not in {"type", "id", "from", "to", "event"}
        ):
            parts.append(f"{key}={target[key]}")
        return "|".join(parts)

    parts = [f"{target_type}:{target_id}"]
    for key in sorted(k for k in target if k not in {"type", "id"}):
        parts.append(f"{key}={target[key]}")
    return "|".join(parts)


def compute_obligation_id(
    family: str,
    typed_target_key: str,
    dimension_id: str,
    coverage_item: str,
) -> str:
    """稳定义务 ID：COB-<FAMILY>-<sha256(key|dimension|item)[:12]>。"""
    payload = f"{typed_target_key}|{dimension_id}|{coverage_item}"
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()[:12]
    return f"COB-{family.upper()}-{digest}"


def _item_status(item: Any) -> str:
    if not isinstance(item, dict):
        return _STATUS_ACTIVE
    status = item.get("status")
    if status in {_STATUS_ACTIVE, _STATUS_DEPRECATED, _STATUS_PENDING}:
        return status
    # 缺省视为 active；未知状态不静默丢弃。
    return _STATUS_ACTIVE


def _is_pending(item: Any) -> bool:
    return _item_status(item) == _STATUS_PENDING


def _eligible(items: Iterable[Any]) -> list[dict]:
    return [
        item
        for item in items
        if isinstance(item, dict) and _item_status(item) != _STATUS_DEPRECATED
    ]


def _target_ids(artifacts: dict, target: dict) -> set[str]:
    """返回与该目标关联的所有需求/规则 ID，用于策略与风险等级合并。"""
    ids: set[str] = set()
    target = target if isinstance(target, dict) else {}
    if target.get("id"):
        ids.add(str(target["id"]))
    if target.get("requirement_id"):
        ids.add(str(target["requirement_id"]))
    if target.get("type") == "business_rule" and target.get("id"):
        for rule in _rules(artifacts):
            if rule.get("id") == target["id"]:
                for requirement_id in rule.get("requirement_ids") or []:
                    ids.add(str(requirement_id))
    return ids


def _target_priorities(artifacts: dict, target: dict) -> list[str]:
    target = target if isinstance(target, dict) else {}
    priorities: list[str] = []
    if target.get("priority") in PRIORITY_TIERS:
        priorities.append(target["priority"])

    requirement_ids = _target_ids(artifacts, target)
    for requirement in _requirements(artifacts):
        if requirement.get("id") in requirement_ids and requirement.get("priority") in PRIORITY_TIERS:
            priorities.append(requirement["priority"])
    return priorities


def determine_tier(artifacts: dict, target: dict, *, include_risk: bool = False) -> str:
    """按需求优先级、策略风险与（可选）风险 IR 取最高风险层。"""
    artifacts = artifacts if isinstance(artifacts, dict) else {}
    tiers: list[str] = []

    for priority in _target_priorities(artifacts, target):
        tier = PRIORITY_TIERS.get(priority)
        if tier:
            tiers.append(tier)

    strategy = artifacts.get("strategy_ir")
    if isinstance(strategy, dict) and strategy.get("risk_level") in TIER_RANK:
        tiers.append(strategy["risk_level"])

    if include_risk:
        risk_ir = artifacts.get("risk_ir")
        target_ids = _target_ids(artifacts, target)
        for risk in _dicts(risk_ir.get("risks")) if isinstance(risk_ir, dict) else []:
            if risk.get("level") not in TIER_RANK:
                continue
            affected = {str(item) for item in risk.get("affected_requirements") or []}
            if target_ids & affected:
                tiers.append(risk["level"])

    if not tiers:
        # 缺省按 MEDIUM：宁可多生成，不静默漏项。
        return "MEDIUM"
    return max(tiers, key=lambda tier: TIER_RANK[tier])


def _items_for_tier(dimension: dict, tier: str) -> list[dict]:
    """按 risk_tiers 裁剪覆盖项；缺少某个 tier 时按 all 处理。"""
    items = [item for item in dimension.get("coverage_items") or [] if isinstance(item, dict)]
    risk_tiers = dimension.get("risk_tiers")
    selected: Any = "all"
    if isinstance(risk_tiers, dict):
        selected = risk_tiers.get(tier, "all")
    if selected == "all" or not isinstance(selected, list):
        return items
    allowed = set(selected)
    return [item for item in items if item.get("id") in allowed]


def _required_evidence(
    dimension: dict,
    expected_values: dict,
) -> list[dict]:
    evidence: list[dict] = []
    for entry in dimension.get("required_evidence") or []:
        if isinstance(entry, str):
            field = entry
            explicit_match = None
        elif isinstance(entry, dict):
            field = entry.get("field")
            explicit_match = entry.get("match")
        else:
            continue
        if not isinstance(field, str) or not field:
            continue
        match = explicit_match or _FIELD_MATCH_DEFAULTS.get(field, "present")
        if match in {"equals", "enum"} and field not in expected_values:
            # 没有可推导值时不能假装是精确匹配。
            match = "present"
        evidence.append({"field": field, "match": match})
    return evidence


def _make_raw(
    *,
    family: str,
    dimension: dict,
    coverage_item: str,
    target: dict,
    source_refs: Any,
    status: str = "uncovered",
    expected_values: dict | None = None,
    question: str | None = None,
) -> dict:
    raw = {
        "family": family,
        "dimension_id": dimension.get("id"),
        "coverage_item": coverage_item,
        "target": dict(target),
        "source_refs": source_refs if isinstance(source_refs, list) else [],
        "status": status,
    }
    if expected_values:
        raw["expected_values"] = expected_values
    if question:
        raw["question"] = question
    return raw


def _pending_question(req_id: str) -> str:
    return f"需求 {req_id} 状态为 pending_confirmation，请确认需求后再生成覆盖义务。"


def _generate_requirement(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    family = "requirement"
    dimension_id = dimension.get("id")
    obligations: list[dict] = []
    for requirement in _eligible(_requirements(artifacts)):
        req_id = requirement.get("id") or ""
        target = {"type": "requirement", "id": req_id}
        item_ids = {item.get("id") for item in items_for_tier(target)}
        pending_source = _is_pending(requirement)
        source_refs = requirement.get("source_refs") or []

        if dimension_id == "REQ":
            if "requirement" not in item_ids:
                continue
            obligations.append(_make_raw(
                family=family,
                dimension=dimension,
                coverage_item="requirement",
                target=target,
                source_refs=source_refs,
                status="pending" if pending_source else "uncovered",
                expected_values={"requirement_id": req_id},
                question=_pending_question(req_id) if pending_source else None,
            ))
        elif dimension_id == "AC":
            if "acceptance_criterion" not in item_ids:
                continue
            criteria = requirement.get("acceptance_criteria")
            criteria = criteria if isinstance(criteria, list) else []
            if not criteria:
                obligations.append(_make_raw(
                    family=family,
                    dimension=dimension,
                    coverage_item="acceptance_criterion",
                    target=target,
                    source_refs=source_refs,
                    status="pending",
                    expected_values={"requirement_id": req_id},
                    question=f"需求 {req_id} 缺少 acceptance_criteria，无法生成验收标准覆盖义务。",
                ))
                continue
            for index, _criterion in enumerate(criteria):
                criterion_target = {
                    "type": "acceptance_criterion",
                    "id": req_id,
                    "index": index,
                }
                obligations.append(_make_raw(
                    family=family,
                    dimension=dimension,
                    coverage_item="acceptance_criterion",
                    target=criterion_target,
                    source_refs=source_refs,
                    status="pending" if pending_source else "uncovered",
                    expected_values={"requirement_id": req_id},
                    question=_pending_question(req_id) if pending_source else None,
                ))
    return obligations


_BVA_ITEMS = ("min", "min_inside", "min_outside", "max", "max_inside", "max_outside")


def _first_present(value: dict, keys: Iterable[str]) -> tuple[bool, Any]:
    for key in keys:
        if key in value and value[key] is not None:
            return True, value[key]
    return False, None


def _shift(value: Any, delta: int | float) -> Any:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError("non-numeric boundary")
    return value + delta


def _numeric(value: Any) -> int | float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def _bva_step(
    boundary: dict,
    lower: Any,
    upper: Any,
    has_lower: bool,
    has_upper: bool,
) -> int | float | None:
    """推导安全步长；不安全时返回 None，由调用方生成 pending。"""
    multiple_of = _numeric(boundary.get("multiple_of"))
    if multiple_of is not None and multiple_of > 0:
        return multiple_of

    precision = boundary.get("precision")
    if (
        isinstance(precision, int)
        and not isinstance(precision, bool)
        and precision >= 0
    ):
        return 10.0 ** -precision

    if has_lower and has_upper:
        low = _numeric(lower)
        high = _numeric(upper)
        if low is None or high is None or high <= low:
            # 退化或非数值区间没有安全的“内侧”样本。
            return None
        if isinstance(low, int) and isinstance(high, int):
            return 1
        return (high - low) / 2

    value = lower if has_lower else upper
    numeric = _numeric(value)
    if numeric is None:
        return None
    if isinstance(numeric, int):
        return 1
    try:
        step = math.ulp(float(numeric))
    except (OverflowError, ValueError):
        return None
    return step if step > 0 else None


def _boundary_value(
    item_id: str,
    lower: Any,
    upper: Any,
    boundary: dict,
    has_lower: bool,
    has_upper: bool,
) -> Any:
    inclusive_min = boundary.get("inclusive_min", True)
    inclusive_max = boundary.get("inclusive_max", True)
    if item_id == "min":
        return lower
    if item_id == "max":
        return upper
    # 排他边界本身即可作为外侧样本，无需步长。
    if item_id == "min_outside" and not inclusive_min:
        return lower
    if item_id == "max_outside" and not inclusive_max:
        return upper

    step = _bva_step(boundary, lower, upper, has_lower, has_upper)
    if step is None or step <= 0:
        raise ValueError("no safe boundary step")

    if item_id == "min_inside":
        value = _shift(lower, step)
        if has_upper:
            if value > upper or (value == upper and not inclusive_max):
                raise ValueError("min_inside outside range")
        return value
    if item_id == "min_outside":
        return _shift(lower, -step)
    if item_id == "max_inside":
        value = _shift(upper, -step)
        if has_lower:
            if value < lower or (value == lower and not inclusive_min):
                raise ValueError("max_inside outside range")
        return value
    if item_id == "max_outside":
        return _shift(upper, step)
    raise KeyError(item_id)


_BOUNDARY_DIMENSIONS = {"BVA", "LENGTH", "DECIMAL"}
_LENGTH_ITEMS = ("min_length", "max_length", "max_length_plus_one")
_DECIMAL_ITEMS = ("precision",)


def _generate_boundary(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    if dimension_id not in _BOUNDARY_DIMENSIONS:
        return []
    family = "boundary"
    obligations: list[dict] = []
    for requirement in _eligible(_requirements(artifacts)):
        req_id = requirement.get("id") or ""
        source_refs = requirement.get("source_refs") or []
        pending_source = _is_pending(requirement)
        for boundary in _dicts(requirement.get("boundaries")):
            # 维度谓词是全局的；这里再按边界实例裁剪，避免跨维度误报 pending。
            if dimension_id == "LENGTH" and not _boundary_has_length(boundary):
                continue
            if dimension_id == "DECIMAL" and not _boundary_has_decimal(boundary):
                continue
            field = boundary.get("field") or boundary.get("name")
            target = {"type": "requirement", "id": req_id}
            if field:
                target["field"] = field
            available = items_for_tier(target)

            if dimension_id == "BVA":
                selected = [item for item in available if item.get("id") in _BVA_ITEMS]
                has_lower, lower = _first_present(boundary, ("min", "minimum"))
                has_upper, upper = _first_present(boundary, ("max", "maximum"))
            elif dimension_id == "LENGTH":
                selected = [item for item in available if item.get("id") in _LENGTH_ITEMS]
                has_lower, lower = _first_present(boundary, ("min_length", "minLength"))
                has_upper, upper = _first_present(boundary, ("max_length", "maxLength"))
            else:  # DECIMAL
                selected = [item for item in available if item.get("id") in _DECIMAL_ITEMS]
                has_lower, lower = _first_present(boundary, ("precision",))
                has_upper, upper = False, None

            for item in selected:
                item_id = item.get("id")
                status = "pending" if pending_source else "uncovered"
                expected: dict = {}
                question: str | None = None

                needs_lower = item_id in {
                    "min", "min_inside", "min_outside",
                    "min_length", "precision",
                }
                needs_upper = item_id in {
                    "max", "max_inside", "max_outside",
                    "max_length", "max_length_plus_one",
                }

                if not field:
                    status = "pending"
                    question = "边界缺少 field，无法推导 boundary_field。"
                elif needs_lower and not has_lower:
                    status = "pending"
                    question = f"边界 {field} 缺少 {item_id} 所需的值，无法推导期望值。"
                    expected = {"boundary_field": field}
                elif needs_upper and not has_upper:
                    status = "pending"
                    question = f"边界 {field} 缺少 {item_id} 所需的值，无法推导期望值。"
                    expected = {"boundary_field": field}
                else:
                    try:
                        if dimension_id == "BVA":
                            value = _boundary_value(
                                item_id, lower, upper, boundary,
                                has_lower, has_upper,
                            )
                        elif item_id == "max_length_plus_one":
                            value = _shift(upper, 1)
                        elif item_id == "max_length":
                            value = upper
                        elif item_id == "min_length":
                            value = lower
                        else:  # DECIMAL precision
                            value = lower
                    except (KeyError, TypeError, ValueError):
                        status = "pending"
                        expected = {"boundary_field": field}
                        question = f"边界 {field} 的值无法推导 {item_id} 的期望值。"
                    else:
                        expected = {"boundary_field": field, "boundary_value": value}

                if pending_source:
                    question = _pending_question(req_id)

                obligations.append(_make_raw(
                    family=family,
                    dimension=dimension,
                    coverage_item=item_id,
                    target=target,
                    source_refs=source_refs,
                    status=status,
                    expected_values=expected,
                    question=question if status == "pending" else None,
                ))
    return obligations


def _generate_functional_rule(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    obligations: list[dict] = []
    for rule in _eligible(_rules(artifacts)):
        rule_id = rule.get("id") or ""
        target = {"type": "business_rule", "id": rule_id, "rule": rule_id}
        item_ids = {item.get("id") for item in items_for_tier(target)}
        if "business_rule" not in item_ids:
            continue

        conditions = rule.get("conditions")
        has_conditions = isinstance(conditions, list) and len(conditions) > 0
        pending_source = _is_pending(rule)
        if has_conditions:
            status = "pending" if pending_source else "uncovered"
            question = (
                f"业务规则 {rule_id} 状态为 pending_confirmation，请确认规则后再生成覆盖义务。"
                if pending_source else None
            )
        else:
            status = "pending"
            question = f"业务规则 {rule_id} 缺少 conditions，无法生成业务规则覆盖义务。"

        obligations.append(_make_raw(
            family="functional",
            dimension=dimension,
            coverage_item="business_rule",
            target=target,
            source_refs=rule.get("source_refs") or [],
            status=status,
            question=question,
        ))
    return obligations


def _generate_functional(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    if dimension_id == "RULE":
        return _generate_functional_rule(artifacts, dimension, items_for_tier)
    if dimension_id not in {"EP-VALID", "EP-INVALID"}:
        return []
    coverage_item = "valid_partition" if dimension_id == "EP-VALID" else "invalid_partition"
    family = "functional"
    obligations: list[dict] = []
    for requirement in _eligible(_requirements(artifacts)):
        req_id = requirement.get("id") or ""
        target = {"type": "requirement", "id": req_id}
        item_ids = {item.get("id") for item in items_for_tier(target)}
        if coverage_item not in item_ids:
            continue
        # 只有存在可划分的结构化输入时才生成有效/无效分区。
        if not (
            _has_any_key(requirement, ("inputs",))
            or _has_any_key(requirement, ("boundaries",))
            or _has_any_key(requirement, ("exceptions",))
        ):
            continue
        pending_source = _is_pending(requirement)
        obligations.append(_make_raw(
            family=family,
            dimension=dimension,
            coverage_item=coverage_item,
            target=target,
            source_refs=requirement.get("source_refs") or [],
            status="pending" if pending_source else "uncovered",
            question=_pending_question(req_id) if pending_source else None,
        ))
    return obligations


_EXCEPTION_KEYWORDS: dict[str, tuple[str, ...]] = {
    "TIMEOUT": ("timeout", "timed out", "超时"),
    "RETRY": ("retry", "重试"),
    "CANCEL": ("cancel", "取消"),
    "CONCURRENCY": ("concurrent", "race", "lock", "并发", "竞争"),
    "RESOURCE": ("resource", "exhaust", "memory", "disk", "资源", "耗尽"),
    "DEPENDENCY": ("dependency", "third-party", "down", "依赖", "第三方"),
    "PARTIAL": ("partial", "部分"),
    "RECOVERY": ("recover", "restore", "恢复"),
    "NETWORK": ("network", "offline", "disconnect", "断网", "网络"),
    "RANGE": ("range", "out of bound", "越界", "范围"),
    "TYPE": ("type", "类型"),
    "FORMAT": ("format", "malformed", "invalid format", "格式"),
    "NULL": ("null", "missing", "empty", "空值", "缺失"),
}

_THRESHOLD_DIMENSIONS = {"TIMEOUT", "RETRY", "RESOURCE"}


def _classify_exception(text: str) -> str | None:
    lowered = text.lower()
    for dimension_id, keywords in _EXCEPTION_KEYWORDS.items():
        if any(keyword in lowered for keyword in keywords):
            return dimension_id
    return None


def _exception_text(exception: Any) -> str | None:
    if isinstance(exception, str):
        return exception
    if isinstance(exception, dict):
        for key in ("description", "text", "message"):
            if isinstance(exception.get(key), str) and exception[key]:
                return exception[key]
    return None


def _exception_policy_present(exception: Any, dimension_id: str) -> bool:
    if not isinstance(exception, dict):
        return False
    if dimension_id == "TIMEOUT":
        return exception.get("timeout_ms") is not None or exception.get("timeout") is not None
    if dimension_id == "RETRY":
        return exception.get("retry_count") is not None or exception.get("max_retries") is not None
    if dimension_id == "RESOURCE":
        return exception.get("limit") is not None or exception.get("threshold") is not None
    return False


def _threshold_question(text: str, dimension_id: str) -> str:
    field = {
        "TIMEOUT": "超时阈值",
        "RETRY": "重试次数/退避策略",
        "RESOURCE": "资源上限/阈值",
    }[dimension_id]
    return f"异常 '{text}' 缺少{field}，请补充后再生成覆盖义务。"


def _exception_instances(
    artifacts: dict,
    dimension_id: str,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    obligations: list[dict] = []

    for requirement in _eligible(_requirements(artifacts)):
        req_id = requirement.get("id") or ""
        target = {"type": "requirement", "id": req_id}
        pending_source = _is_pending(requirement)
        for exception in requirement.get("exceptions") or []:
            text = _exception_text(exception)
            if text is None:
                continue
            classification = _classify_exception(text)
            if classification is None:
                # 无法归类时在 NULL 维度生成 pending，绝不静默丢弃。
                if dimension_id != "NULL":
                    continue
                status = "pending"
                question = f"异常 '{text}' 无法归类到具体异常类型，请补充结构化异常信息。"
            elif classification != dimension_id:
                continue
            elif dimension_id in _THRESHOLD_DIMENSIONS and not _exception_policy_present(
                exception, dimension_id
            ):
                status = "pending"
                question = _threshold_question(text, dimension_id)
            else:
                status = "uncovered"
                question = None

            if pending_source:
                status = "pending"
                question = _pending_question(req_id)

            if status == "pending" and not question:
                question = f"异常 '{text}' 信息不足，无法生成覆盖义务。"

            selected = [
                item for item in items_for_tier(target)
                if item.get("id") is not None
            ]
            for item in selected:
                obligations.append(_make_raw(
                    family="exception",
                    dimension=dimension,
                    coverage_item=item["id"],
                    target={"type": "requirement", "id": req_id, "exception": text},
                    source_refs=requirement.get("source_refs") or [],
                    status=status,
                    question=question if status == "pending" else None,
                ))

    for rule in _eligible(_rules(artifacts)):
        rule_id = rule.get("id") or ""
        target = {"type": "business_rule", "id": rule_id}
        pending_source = _is_pending(rule)
        for exception in rule.get("exceptions") or []:
            text = _exception_text(exception)
            if text is None:
                continue
            classification = _classify_exception(text)
            if classification is None:
                if dimension_id != "NULL":
                    continue
                status = "pending"
                question = f"异常 '{text}' 无法归类到具体异常类型，请补充结构化异常信息。"
            elif classification != dimension_id:
                continue
            elif dimension_id in _THRESHOLD_DIMENSIONS and not _exception_policy_present(
                exception, dimension_id
            ):
                status = "pending"
                question = _threshold_question(text, dimension_id)
            else:
                status = "uncovered"
                question = None

            if pending_source:
                status = "pending"
                question = f"业务规则 {rule_id} 状态为 pending_confirmation，请确认规则后再生成覆盖义务。"

            if status == "pending" and not question:
                question = f"异常 '{text}' 信息不足，无法生成覆盖义务。"

            selected = [
                item for item in items_for_tier(target)
                if item.get("id") is not None
            ]
            for item in selected:
                obligations.append(_make_raw(
                    family="exception",
                    dimension=dimension,
                    coverage_item=item["id"],
                    target={
                        "type": "business_rule",
                        "id": rule_id,
                        "condition": 0,
                        "exception": text,
                    },
                    source_refs=rule.get("source_refs") or [],
                    status=status,
                    question=question if status == "pending" else None,
                ))
    return obligations


def _generate_exception(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    return _exception_instances(
        artifacts,
        str(dimension.get("id") or ""),
        dimension,
        items_for_tier,
    )


# ---------------------------------------------------------------------------
# decision / state / permission 生成器
# ---------------------------------------------------------------------------

_MAX_DECISION_COMBINATIONS = 256


def _first_text(value: dict, keys: Iterable[str]) -> str | None:
    for key in keys:
        candidate = value.get(key)
        if isinstance(candidate, str) and candidate:
            return candidate
    return None


def _names(values: Any) -> list[str]:
    """把字符串或 {id/name} 对象列表归一化为名称列表。"""
    result: list[str] = []
    for value in values if isinstance(values, list) else []:
        if isinstance(value, str) and value:
            result.append(value)
        elif isinstance(value, dict):
            name = value.get("id") or value.get("name")
            if isinstance(name, str) and name:
                result.append(name)
    return result


def _item_selected(
    items_for_tier: Callable[[dict], list[dict]],
    target: dict,
    item_id: str,
) -> bool:
    return item_id in {item.get("id") for item in items_for_tier(target)}


# -- state ------------------------------------------------------------------

_STATE_DIMENSION_ITEMS = {
    "STATE": "state",
    "TRANS-VALID": "transition_valid",
    "TRANS-INVALID": "transition_invalid",
    "TRANS-PAIR": "transition_pair",
    "GUARD": "guard",
    "SIDE-EFFECT": "side_effect",
    "TERMINAL": "terminal",
    "ROUND-TRIP": "round_trip",
}


def _state_sources(artifacts: dict) -> list[dict]:
    sources: list[dict] = []
    for model in _eligible(_models(artifacts)):
        if model.get("type") != "state_transition":
            continue
        sources.append({
            "id": str(model.get("id") or ""),
            "states": model.get("states"),
            "transitions": model.get("transitions"),
            "source": model,
            "is_model": True,
        })
    if sources:
        return sources
    # 没有结构化模型时，requirement.states 仍可作为状态来源。
    for requirement in _eligible(_requirements(artifacts)):
        if not _has_any_key(requirement, ("states",)):
            continue
        sources.append({
            "id": str(requirement.get("id") or ""),
            "states": requirement.get("states"),
            "transitions": requirement.get("transitions"),
            "source": requirement,
            "is_model": False,
        })
    return sources


def _state_label(source: dict) -> str:
    return (
        f"状态模型 {source['id']}"
        if source["is_model"]
        else f"需求 {source['id']}"
    )


def _generate_state(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    item_id = _STATE_DIMENSION_ITEMS.get(dimension_id)
    if item_id is None:
        return []
    family = "state"
    obligations: list[dict] = []

    for source in _state_sources(artifacts):
        source_model = source["source"]
        source_id = source["id"]
        label = _state_label(source)
        pending_source = _is_pending(source_model)
        source_refs = source_model.get("source_refs") or []
        base_target = {"type": "state", "id": source_id}
        if not _item_selected(items_for_tier, base_target, item_id):
            continue

        declared = _names(source["states"])
        transitions = _dicts(source["transitions"])
        valid: list[dict] = []
        malformed: list[dict] = []
        for index, transition in enumerate(transitions):
            from_state = _first_text(transition, ("from_state", "from"))
            event = _first_text(transition, ("event",))
            to_state = _first_text(transition, ("to_state", "to"))
            if from_state is None or event is None or to_state is None:
                malformed.append({"index": index, "transition": transition})
                continue
            valid.append({
                "index": index,
                "transition": transition,
                "from": from_state,
                "event": event,
                "to": to_state,
            })
        states = sorted(
            set(declared)
            | {item["from"] for item in valid}
            | {item["to"] for item in valid}
        )
        base_status = "pending" if pending_source else "uncovered"
        pending_question = _pending_question(source_id) if pending_source else None

        def add(
            target: dict,
            expected: dict,
            *,
            status: str | None = None,
            question: str | None = None,
        ) -> None:
            if status is None:
                status = base_status
            if status == "pending":
                question = (
                    question
                    or pending_question
                    or f"{label} 来源信息不足，无法生成覆盖义务。"
                )
            obligations.append(_make_raw(
                family=family,
                dimension=dimension,
                coverage_item=item_id,
                target=target,
                source_refs=source_refs,
                status=status,
                expected_values=expected,
                question=question,
            ))

        if dimension_id == "STATE":
            if not states:
                add(base_target, {}, status="pending",
                    question=f"{label} 缺少 states，无法生成状态覆盖义务。")
                continue
            for state in states:
                add({**base_target, "state": state}, {"to_state": state})
            continue

        if not transitions:
            add(base_target, {}, status="pending",
                question=f"{label} 有 states 但缺少 transitions，无法生成 {item_id} 覆盖义务。")
            continue

        if not valid:
            add(base_target, {}, status="pending",
                question=f"{label} 的 transitions 缺少 from_state/event/to_state，无法推导 {item_id}。")
            continue

        if dimension_id == "TRANS-VALID":
            for item in valid:
                transition = item["transition"]
                transition_pending = _is_pending(transition)
                add(
                    {
                        **base_target,
                        "from": item["from"],
                        "to": item["to"],
                        "event": item["event"],
                    },
                    {
                        "from_state": item["from"],
                        "event": item["event"],
                        "to_state": item["to"],
                    },
                    status="pending" if transition_pending else None,
                    question=(
                        f"迁移 {item['from']} -{item['event']}-> {item['to']} "
                        "状态为 pending_confirmation，请确认后再生成覆盖义务。"
                        if transition_pending else None
                    ),
                )
            for malformed_item in malformed:
                transition = malformed_item["transition"]
                add(
                    {
                        **base_target,
                        "transition": transition.get("id") or malformed_item["index"],
                    },
                    {},
                    status="pending",
                    question=f"{label} 的迁移缺少 from_state/event/to_state。",
                )
            continue

        if dimension_id == "TRANS-INVALID":
            valid_pairs = {(item["from"], item["event"]) for item in valid}
            events = sorted({item["event"] for item in valid})
            for state in states:
                for event in events:
                    if (state, event) in valid_pairs:
                        continue
                    add(
                        {**base_target, "from": state, "to": None, "event": event},
                        {"from_state": state, "event": event, "to_state": None},
                    )
            continue

        if dimension_id == "TRANS-PAIR":
            pairs = sorted({(item["from"], item["to"]) for item in valid})
            for from_state, to_state in pairs:
                add(
                    {**base_target, "from": from_state, "to": to_state, "pair": True},
                    {"from_state": from_state, "to_state": to_state},
                )
            continue

        if dimension_id == "GUARD":
            for item in valid:
                transition = item["transition"]
                if not _has_any_key(transition, ("guard", "guards")):
                    continue
                guards = transition.get("guards")
                guard = guards if isinstance(guards, list) and guards else transition.get("guard")
                transition_pending = _is_pending(transition)
                add(
                    {
                        **base_target,
                        "from": item["from"],
                        "to": item["to"],
                        "event": item["event"],
                        "transition": transition.get("id") or item["index"],
                    },
                    {
                        "from_state": item["from"],
                        "event": item["event"],
                        "to_state": item["to"],
                        "guard": guard,
                    },
                    status="pending" if transition_pending else None,
                    question=(
                        f"迁移 {item['from']} -{item['event']}-> {item['to']} "
                        "状态为 pending_confirmation，请确认后再生成覆盖义务。"
                        if transition_pending else None
                    ),
                )
            continue

        if dimension_id == "SIDE-EFFECT":
            for item in valid:
                transition = item["transition"]
                side_effects = transition.get("side_effects")
                if not (isinstance(side_effects, list) and side_effects):
                    continue
                transition_pending = _is_pending(transition)
                add(
                    {
                        **base_target,
                        "from": item["from"],
                        "to": item["to"],
                        "event": item["event"],
                        "transition": transition.get("id") or item["index"],
                    },
                    {
                        "from_state": item["from"],
                        "event": item["event"],
                        "expected_effect": side_effects,
                    },
                    status="pending" if transition_pending else None,
                    question=(
                        f"迁移 {item['from']} -{item['event']}-> {item['to']} "
                        "状态为 pending_confirmation，请确认后再生成覆盖义务。"
                        if transition_pending else None
                    ),
                )
            continue

        if dimension_id == "TERMINAL":
            outgoing = {item["from"] for item in valid}
            for state in states:
                if state in outgoing:
                    continue
                add(
                    {**base_target, "state": state},
                    {"expected_state": state},
                )
            continue

        if dimension_id == "ROUND-TRIP":
            adjacency: dict[str, set[str]] = {}
            for item in valid:
                adjacency.setdefault(item["from"], set()).add(item["to"])

            def can_return(start: str) -> bool:
                stack = list(adjacency.get(start, ()))
                seen: set[str] = set()
                while stack:
                    current = stack.pop()
                    if current == start:
                        return True
                    if current in seen:
                        continue
                    seen.add(current)
                    stack.extend(adjacency.get(current, ()))
                return False

            for state in states:
                if not can_return(state):
                    continue
                add(
                    {**base_target, "from": state, "to": state, "round_trip": True},
                    {"from_state": state, "to_state": state},
                )
            continue

    return obligations


# -- decision ---------------------------------------------------------------

_DECISION_DIMENSION_ITEMS = {
    "RULE": "rule",
    "ACTION": "action",
    "IMPOSSIBLE": "impossible",
    "CONFLICT": "conflict",
}


def _decision_models(artifacts: dict) -> list[dict]:
    return [
        model for model in _eligible(_models(artifacts))
        if model.get("type") == "decision_table"
    ]


def _canonical_dict(value: dict) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, default=str)


def _rule_covers(rule: dict, vector: dict) -> bool:
    when = rule.get("when")
    if not isinstance(when, dict) or not when:
        return False
    return all(
        key in vector and vector[key] == value
        for key, value in when.items()
    )


def _rule_actions(rule: dict) -> list[str]:
    actions = rule.get("actions")
    if isinstance(actions, str):
        actions = [actions]
    if not isinstance(actions, list):
        return []
    return [action for action in actions if isinstance(action, str) and action]


def _generate_decision(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    item_id = _DECISION_DIMENSION_ITEMS.get(dimension_id)
    if item_id is None:
        return []
    family = "decision"
    obligations: list[dict] = []

    models = _decision_models(artifacts)
    if not models:
        # 谓词可能由业务规则 conditions 触发；没有结构化决策表时给出 pending。
        for rule in _eligible(_rules(artifacts)):
            if not _has_any_key(rule, ("conditions",)):
                continue
            rule_id = str(rule.get("id") or "")
            target = {"type": "decision", "id": rule_id, "rule": rule_id}
            if not _item_selected(items_for_tier, target, item_id):
                continue
            question = (
                f"业务规则 {rule_id} 状态为 pending_confirmation，请确认规则后再生成覆盖义务。"
                if _is_pending(rule)
                else f"业务规则 {rule_id} 缺少结构化 decision_table 模型，无法生成决策覆盖义务。"
            )
            obligations.append(_make_raw(
                family=family,
                dimension=dimension,
                coverage_item=item_id,
                target=target,
                source_refs=rule.get("source_refs") or [],
                status="pending",
                question=question,
            ))
        return obligations

    for model in models:
        model_id = str(model.get("id") or "")
        base_target = {"type": "decision", "id": model_id}
        if not _item_selected(items_for_tier, base_target, item_id):
            continue
        pending_source = _is_pending(model)
        source_refs = model.get("source_refs") or []
        conditions = _dicts(model.get("conditions"))
        rules = _eligible(_dicts(model.get("rules") or model.get("decisions")))
        base_status = "pending" if pending_source else "uncovered"
        pending_question = _pending_question(model_id) if pending_source else None

        def add(
            target: dict,
            expected: dict,
            *,
            status: str | None = None,
            question: str | None = None,
        ) -> None:
            if status is None:
                status = base_status
            if status == "pending":
                question = (
                    question
                    or pending_question
                    or f"决策模型 {model_id} 来源信息不足，无法生成覆盖义务。"
                )
            obligations.append(_make_raw(
                family=family,
                dimension=dimension,
                coverage_item=item_id,
                target=target,
                source_refs=source_refs,
                status=status,
                expected_values=expected,
                question=question,
            ))

        if dimension_id == "RULE":
            if not rules:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 缺少 rules，无法生成规则覆盖义务。")
                continue
            for index, rule in enumerate(rules):
                rule_id = str(rule.get("id") or f"#{index}")
                target = {**base_target, "rule": rule_id}
                when = rule.get("when")
                actions = _rule_actions(rule)
                status: str | None = None
                question: str | None = None
                if pending_source:
                    status, question = "pending", pending_question
                elif _is_pending(rule):
                    status = "pending"
                    question = (
                        f"决策规则 {rule_id} 状态为 pending_confirmation，"
                        "请确认规则后再生成覆盖义务。"
                    )
                elif not isinstance(when, dict) or not when:
                    status = "pending"
                    question = f"决策规则 {rule_id} 缺少 when 条件向量，无法推导期望动作。"
                elif not actions:
                    status = "pending"
                    question = f"决策规则 {rule_id} 缺少 actions，无法推导期望动作。"
                expected: dict = {"rule_id": rule_id}
                if isinstance(when, dict) and when:
                    expected["condition_values"] = when
                if actions:
                    expected["expected_action"] = (
                        actions[0] if len(actions) == 1 else actions
                    )
                add(target, expected, status=status, question=question)
            continue

        if dimension_id == "ACTION":
            action_set = set(_names(model.get("actions")))
            for rule in rules:
                action_set.update(_rule_actions(rule))
            actions = sorted(action_set)
            if not actions:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 缺少 actions，无法生成动作覆盖义务。")
                continue
            for action in actions:
                add(
                    {**base_target, "action": action},
                    {"action": action, "expected_action": action},
                )
            continue

        if dimension_id == "IMPOSSIBLE":
            if not conditions or not rules:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 缺少 conditions 或 rules，无法推导不可达组合。")
                continue
            if any(
                not isinstance(rule.get("when"), dict) or not rule.get("when")
                for rule in rules
            ):
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 的 rules 缺少 when 条件向量，无法推导不可达组合。")
                continue
            names: list[str] = []
            value_lists: list[list[Any]] = []
            invalid = False
            for condition in conditions:
                name = condition.get("name")
                values = condition.get("values")
                if (
                    not isinstance(name, str) or not name
                    or not isinstance(values, list) or not values
                ):
                    invalid = True
                    break
                names.append(name)
                value_lists.append(values)
            if invalid:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 的 conditions 缺少 name/values，无法推导不可达组合。")
                continue
            total = math.prod(len(values) for values in value_lists)
            if total > _MAX_DECISION_COMBINATIONS:
                add(base_target, {}, status="pending",
                    question=(
                        f"决策模型 {model_id} 的条件组合数 {total} 超过上限 "
                        f"{_MAX_DECISION_COMBINATIONS}，请拆分决策表。"
                    ))
                continue
            for combination in itertools.product(*value_lists):
                vector = dict(zip(names, combination))
                if any(_rule_covers(rule, vector) for rule in rules):
                    continue
                add(
                    {**base_target, "combination": _canonical_dict(vector)},
                    {"condition_values": vector},
                )
            continue

        if dimension_id == "CONFLICT":
            if not rules:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 缺少 rules，无法检测规则冲突。")
                continue
            groups: dict[str, dict] = {}
            for index, rule in enumerate(rules):
                when = rule.get("when")
                if not isinstance(when, dict) or not when:
                    continue
                key = _canonical_dict(when)
                group = groups.setdefault(key, {"when": when, "rule_ids": []})
                group["rule_ids"].append(str(rule.get("id") or f"#{index}"))
            if not groups:
                add(base_target, {}, status="pending",
                    question=f"决策模型 {model_id} 的 rules 缺少 when 条件向量，无法检测规则冲突。")
                continue
            for group in groups.values():
                if len(group["rule_ids"]) < 2:
                    continue
                add(
                    {**base_target, "combination": _canonical_dict(group["when"])},
                    {
                        "condition_values": group["when"],
                        "rule_ids": group["rule_ids"],
                    },
                )
            continue

    return obligations


# -- permission -------------------------------------------------------------

_PERMISSION_DIMENSION_ITEMS = {
    "ALLOW": ("allow",),
    "DENY": ("deny",),
    "OWNERSHIP": ("allow_owner", "deny_other"),
    "ESCALATION": ("escalation",),
    "UNAUTHENTICATED": ("unauthenticated",),
    "CROSS-TENANT": ("cross_tenant",),
}

_UNAUTHENTICATED_ROLES = {"anonymous", "unauthenticated", "guest"}
_CROSS_TENANT_MARKERS = {"cross_tenant", "cross-tenant"}


def _permission_sources(artifacts: dict) -> list[dict]:
    sources: list[dict] = []
    for model in _eligible(_models(artifacts)):
        if model.get("type") != "role_permission":
            continue
        sources.append({
            "id": str(model.get("id") or ""),
            "roles": model.get("roles"),
            "permissions": model.get("permissions"),
            "source": model,
            "is_model": True,
        })
    if sources:
        return sources
    for requirement in _eligible(_requirements(artifacts)):
        if not _has_any_key(requirement, ("roles",)):
            continue
        sources.append({
            "id": str(requirement.get("id") or ""),
            "roles": requirement.get("roles"),
            "permissions": requirement.get("permissions"),
            "source": requirement,
            "is_model": False,
        })
    return sources


def _permission_role(entry: dict) -> str | None:
    role = entry.get("role")
    if isinstance(role, dict):
        role = role.get("name") or role.get("id")
    return role if isinstance(role, str) and role else None


def _permission_owner(entry: dict) -> str:
    owner = entry.get("ownership") or entry.get("owner") or "owner"
    return str(owner)


def _permission_effect(entry: dict) -> str:
    return "allow" if entry.get("effect") == "allow" else "deny"


def _generate_permission(
    artifacts: dict,
    dimension: dict,
    items_for_tier: Callable[[dict], list[dict]],
) -> list[dict]:
    dimension_id = dimension.get("id")
    item_ids = _PERMISSION_DIMENSION_ITEMS.get(dimension_id)
    if item_ids is None:
        return []
    family = "permission"
    obligations: list[dict] = []

    for source in _permission_sources(artifacts):
        source_model = source["source"]
        source_id = source["id"]
        pending_source = _is_pending(source_model)
        source_refs = source_model.get("source_refs") or []
        base_target = {"type": "permission", "id": source_id}
        selected = {item.get("id") for item in items_for_tier(base_target)}
        if not selected & set(item_ids):
            continue

        permissions = [
            entry
            for entry in _eligible(_dicts(source["permissions"]))
            if _permission_role(entry) is not None
        ]
        roles = sorted(
            set(_names(source["roles"]))
            | {role for role in (_permission_role(entry) for entry in permissions) if role}
        )
        base_status = "pending" if pending_source else "uncovered"
        pending_question = _pending_question(source_id) if pending_source else None

        def add(
            target: dict,
            expected: dict,
            coverage_item: str,
            *,
            status: str | None = None,
            question: str | None = None,
        ) -> None:
            if coverage_item not in selected:
                return
            if status is None:
                status = base_status
            if status == "pending":
                question = (
                    question
                    or pending_question
                    or f"权限模型 {source_id} 来源信息不足，无法生成覆盖义务。"
                )
            obligations.append(_make_raw(
                family=family,
                dimension=dimension,
                coverage_item=coverage_item,
                target=target,
                source_refs=source_refs,
                status=status,
                expected_values=expected,
                question=question,
            ))

        if not roles and not permissions:
            for item_id in item_ids:
                add(
                    base_target, {}, item_id, status="pending",
                    question=f"权限模型 {source_id} 缺少 roles/permissions，无法生成权限覆盖义务。",
                )
            continue

        action_set: set[str] = set(_names(source_model.get("actions")))
        for entry in permissions:
            action = entry.get("action")
            if isinstance(action, str) and action:
                action_set.add(action)
        actions = sorted(action_set) or ["*"]
        if permissions:
            # 权限矩阵同时覆盖本人与他人资源。
            owners = sorted(
                {_permission_owner(entry) for entry in permissions}
                | {"owner", "other"}
            )
        else:
            # 有角色无任何权限声明时，按角色生成一条默认拒绝。
            owners = ["owner"]

        for role in roles or ["*"]:
            for action in actions:
                for owner in owners:
                    matched: dict | None = None
                    for entry in permissions:
                        if _permission_role(entry) != role:
                            continue
                        entry_action = entry.get("action")
                        if entry_action not in (action, "*"):
                            continue
                        if _permission_owner(entry) != owner:
                            continue
                        matched = entry
                        break
                    effect = _permission_effect(matched) if matched else "deny"
                    expected = {
                        "role": role,
                        "action": action,
                        "owner": owner,
                        "expected_result": effect,
                    }
                    target = {
                        **base_target,
                        "role": role,
                        "action": action,
                        "owner": owner,
                    }
                    entry_status = None
                    entry_question = None
                    if matched is not None and _is_pending(matched):
                        entry_status = "pending"
                        entry_question = (
                            f"权限条目 {role}/{action}/{owner} 状态为 "
                            "pending_confirmation，请确认后再生成覆盖义务。"
                        )
                    if effect == "allow":
                        add(target, expected, "allow",
                            status=entry_status, question=entry_question)
                    else:
                        add(target, expected, "deny",
                            status=entry_status, question=entry_question)
                    if owner == "other":
                        add(target, expected, "deny_other",
                            status=entry_status, question=entry_question)
                    elif owner == "owner" and effect == "allow":
                        add(target, expected, "allow_owner",
                            status=entry_status, question=entry_question)

        if "escalation" in selected:
            escalation_roles: set[str] = set()
            declaration = (
                source_model.get("escalations")
                or source_model.get("escalation")
            )
            if isinstance(declaration, dict):
                escalation_roles.update(_names(declaration.get("roles")))
                if declaration.get("enabled") is True:
                    escalation_roles.update(roles)
            elif isinstance(declaration, list):
                escalation_roles.update(_names(declaration))
            elif declaration is True:
                escalation_roles.update(roles)
            for entry in permissions:
                if (
                    entry.get("escalation") is True
                    or entry.get("effect") in {"escalate", "escalation"}
                ):
                    role = _permission_role(entry)
                    if role:
                        escalation_roles.add(role)
            if not escalation_roles:
                add(
                    base_target, {}, "escalation", status="pending",
                    question=f"权限模型 {source_id} 缺少提权规则/角色，无法生成提权覆盖义务。",
                )
            else:
                for role in sorted(escalation_roles):
                    add(
                        {**base_target, "role": role, "action": "*", "owner": "*"},
                        {
                            "role": role,
                            "action": "*",
                            "owner": "*",
                            "expected_result": "allow",
                        },
                        "escalation",
                    )

        if "unauthenticated" in selected:
            unauthenticated_roles = sorted({
                role for entry in permissions
                for role in [_permission_role(entry)]
                if role and role.lower() in _UNAUTHENTICATED_ROLES
            })
            declared = source_model.get("unauthenticated") is True
            if not unauthenticated_roles and not declared:
                add(
                    base_target, {}, "unauthenticated", status="pending",
                    question=f"权限模型 {source_id} 缺少未认证访问声明，无法生成未认证覆盖义务。",
                )
            else:
                for role in unauthenticated_roles or ["unauthenticated"]:
                    add(
                        {**base_target, "role": role, "action": "*", "owner": "*"},
                        {
                            "role": role,
                            "action": "*",
                            "owner": "*",
                            "expected_result": "deny",
                        },
                        "unauthenticated",
                    )

        if "cross_tenant" in selected:
            cross_tenant_roles: set[str] = set()
            for entry in permissions:
                marker = (
                    entry.get("ownership")
                    or entry.get("scope")
                    or entry.get("tenant")
                )
                if isinstance(marker, str) and marker in _CROSS_TENANT_MARKERS:
                    role = _permission_role(entry)
                    if role:
                        cross_tenant_roles.add(role)
            declared = bool(
                source_model.get("cross_tenant")
                or source_model.get("tenants")
            )
            if not cross_tenant_roles and not declared:
                add(
                    base_target, {}, "cross_tenant", status="pending",
                    question=f"权限模型 {source_id} 缺少跨租户访问声明，无法生成跨租户覆盖义务。",
                )
            else:
                for role in sorted(cross_tenant_roles) or list(roles) or ["*"]:
                    add(
                        {**base_target, "role": role, "action": "*", "owner": "*"},
                        {
                            "role": role,
                            "action": "*",
                            "owner": "*",
                            "expected_result": "deny",
                        },
                        "cross_tenant",
                    )

    return obligations


GENERATORS: dict[str, Callable[[dict, dict, Callable[[dict], list[dict]]], list[dict]]] = {
    "requirement": _generate_requirement,
    "functional": _generate_functional,
    "boundary": _generate_boundary,
    "exception": _generate_exception,
    "decision": _generate_decision,
    "state": _generate_state,
    "permission": _generate_permission,
}


def _finalize_obligation(
    raw: dict,
    dimension: dict,
    risk_level: str,
) -> dict:
    family = raw["family"]
    target = raw["target"]
    expected_values = raw.get("expected_values") or {}
    status = raw.get("status", "uncovered")
    obligation = {
        "obligation_id": compute_obligation_id(
            family,
            typed_target_key(target),
            dimension.get("id") or "",
            raw["coverage_item"],
        ),
        "origin": "catalog",
        "family": family,
        "dimension_id": dimension.get("id"),
        "coverage_item": raw["coverage_item"],
        "technique": dimension.get("technique"),
        "target": target,
        "risk_level": risk_level,
        "required_evidence": _required_evidence(
            dimension,
            expected_values,
        ),
        "source_refs": raw.get("source_refs") or [],
        "status": status,
        "covered_by": {"test_point_ids": [], "test_case_ids": []},
        "disposition": None,
    }
    if expected_values:
        obligation["expected_values"] = expected_values
    if status == "pending":
        obligation["question"] = raw.get("question") or "来源信息不足，无法生成覆盖义务。"
    return obligation


def derive_obligations(
    artifacts: dict,
    catalog: dict,
    *,
    tier_override: str | None = None,
) -> list[dict]:
    """从来源 IR 与目录生成稳定、可复现的覆盖义务列表。"""
    if tier_override is not None and tier_override not in TIER_RANK:
        raise ValueError(f"非法风险层 {tier_override!r}")
    load_catalog_dict(catalog)
    artifacts = artifacts if isinstance(artifacts, dict) else {}

    def tier_for(target: dict) -> str:
        if tier_override is not None:
            return tier_override
        return determine_tier(artifacts, target, include_risk=True)

    obligations: list[dict] = []
    seen: set[str] = set()
    for family in catalog.get("families") or []:
        family_id = family.get("id") if isinstance(family, dict) else None
        generator = GENERATORS.get(family_id)
        if generator is None:
            raise ValueError(f"未注册 family {family_id!r} 的生成器")
        for dimension in family.get("dimensions") or []:
            if not isinstance(dimension, dict):
                continue
            applies_when = dimension.get("applies_when")
            # 谓词是目录级的，用空目标求值以覆盖所有来源实例。
            if not evaluate_predicate(applies_when, artifacts, {}):
                continue

            def items_for_tier(target: dict, dimension: dict = dimension) -> list[dict]:
                return _items_for_tier(dimension, tier_for(target))

            for raw in generator(artifacts, dimension, items_for_tier):
                risk_level = tier_for(raw["target"])
                obligation = _finalize_obligation(raw, dimension, risk_level)
                obligation_id = obligation["obligation_id"]
                if obligation_id in seen:
                    continue
                seen.add(obligation_id)
                obligations.append(obligation)

    obligations.sort(
        key=lambda obligation: (
            obligation["family"],
            typed_target_key(obligation["target"]),
            obligation["dimension_id"],
            obligation["coverage_item"],
        )
    )
    return obligations
