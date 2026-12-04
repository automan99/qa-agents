"""从核心业务 DAG 生成候选 DSH 工作流。"""
from __future__ import annotations

from pathlib import Path

import yaml


def generate_dsh_workflow(dag: dict) -> dict:
    nodes: list[dict] = []
    fanout_ids: list[str] = []
    depended_on: set[str] = set()

    for node in dag.get("nodes", []):
        if not isinstance(node, dict):
            continue
        node_id = node.get("id")
        if node_id:
            depended_on.update(node.get("depends_on", []) or [])
        if node.get("fan_out"):
            fanout_ids.append(node_id)
        node_type = "task"
        if node.get("parallel_group"):
            node_type = "parallel"
        elif node.get("gate_after"):
            node_type = "condition"
        nodes.append(
            {
                "id": node_id,
                "name": node.get("name"),
                "agent": node.get("agent"),
                "type": node_type,
                "depends_on": list(node.get("depends_on", []) or []),
                "gate": node.get("gate_after"),
                "fan_out": node.get("fan_out"),
            }
        )

    merge_id = "MERGE-CASES"
    if fanout_ids:
        nodes.append(
            {
                "id": merge_id,
                "type": "merge",
                "description": "合并各模块的用例产物，并检测重复 ID。",
                "depends_on": list(fanout_ids),
            }
        )
        fanout_set = set(fanout_ids)
        for node in nodes:
            if node["id"] == merge_id:
                continue
            dependencies = node.get("depends_on", [])
            if any(dependency in fanout_set for dependency in dependencies):
                node["depends_on"] = [
                    merge_id if dependency in fanout_set else dependency
                    for dependency in dependencies
                ]

    leaves = [
        node["id"]
        for node in dag.get("nodes", [])
        if isinstance(node, dict)
        and node.get("id")
        and node["id"] not in depended_on
    ]

    repair = dag.get("repair_loop", {}) or {}
    nodes.append(
        {
            "id": "REPAIR-LOOP",
            "type": "loop",
            "max_rounds": repair.get("max_rounds", 2),
            "targets": list(repair.get("targets", []) or []),
            "gate": repair.get("gate"),
            "depends_on": ["A8"] if dag.get("id") == "first-design" else ["C6"],
        }
    )
    nodes.append(
        {
            "id": "HUMAN-APPROVAL",
            "type": "human_approval",
            "description": "确认未解决的文档冲突，并批准发布。",
            "depends_on": leaves,
        }
    )

    return {
        "workflow_id": dag.get("id"),
        "version": dag.get("version", "1.0.0"),
        "status": "candidate_unverified",
        "nodes": nodes,
        "notes": [
            "这里只是候选映射；请对照目标 DSH Workflow schema 再验证。",
            "门禁阻塞由工具平面执行；工作流条件只负责路由。",
            "在 DSH 能力验证完成之前，不要声称这个工作流可以安装。",
        ],
    }


def write_dsh_workflow(dag_path: Path, output_path: Path) -> Path:
    dag = yaml.safe_load(Path(dag_path).read_text(encoding="utf-8"))
    workflow = generate_dsh_workflow(dag)
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        yaml.safe_dump(workflow, sort_keys=False, allow_unicode=True),
        encoding="utf-8",
    )
    return output_path
