"""DAG 加载与有界并行计划。"""
from __future__ import annotations

from pathlib import Path

import yaml


def load_dag(path: Path) -> dict:
    data = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("nodes"), list):
        raise ValueError(f"DAG 无效：{path}")
    return data


def ready_nodes(dag: dict, completed: set[str]) -> list[dict]:
    completed = set(completed)
    ready: list[dict] = []
    for node in dag["nodes"]:
        if not isinstance(node, dict):
            continue
        node_id = node.get("id")
        if not node_id or node_id in completed:
            continue
        depends_on = node.get("depends_on", []) or []
        if all(dependency in completed for dependency in depends_on):
            ready.append(node)
    return ready


def build_plan(
    dag: dict,
    completed: set[str],
    max_parallel: int = 4,
    module_groups: dict[str, list[str]] | None = None,
) -> dict:
    if max_parallel < 1:
        raise ValueError("max_parallel 必须大于等于 1")

    ready = ready_nodes(dag, completed)
    expanded: list[dict] = []
    for node in ready:
        if node.get("fan_out") == "by_module" and module_groups:
            for module in sorted(module_groups):
                item = dict(node)
                item["id"] = f"{node['id']}:{module}"
                item["parent"] = node["id"]
                item["module"] = module
                expanded.append(item)
        else:
            expanded.append(node)

    selected = expanded[:max_parallel]
    deferred = [node["id"] for node in expanded[max_parallel:]]

    parallel_groups: dict[str, list[str]] = {}
    for node in selected:
        group = node.get("parallel_group")
        if group:
            parallel_groups.setdefault(group, []).append(node["id"])

    return {
        "dag_id": dag.get("id"),
        "completed": sorted(completed),
        "max_parallel": max_parallel,
        "ready": [node["id"] for node in selected],
        "parallel_groups": parallel_groups,
        "deferred": deferred,
    }
