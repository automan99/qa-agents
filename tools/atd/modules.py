"""把测试点组织成模块并行分发单元。"""
from __future__ import annotations

from .common import slugify_identifier


def group_test_points(test_points: list[dict]) -> dict[str, list[str]]:
    groups: dict[str, list[str]] = {}
    for point in test_points:
        if not isinstance(point, dict):
            continue
        point_id = point.get("id")
        if not point_id:
            continue
        module = slugify_identifier(point.get("module") or "unassigned")
        groups.setdefault(module, []).append(point_id)
    return groups


def build_module_plan(test_points: list[dict]) -> dict:
    groups = group_test_points(test_points)
    modules = {}
    for module, point_ids in groups.items():
        modules[module] = {
            "test_point_ids": point_ids,
            "case_id_prefix": f"TC-{module.upper().replace('_', '-')}-",
        }
    return {"modules": modules}
