"""覆盖项目录加载、校验与适用谓词注册表。"""
from __future__ import annotations

from pathlib import Path
from typing import Any, Callable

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
    boundary_keys = ("min", "max", "length", "min_length", "max_length", "range", "pattern")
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
