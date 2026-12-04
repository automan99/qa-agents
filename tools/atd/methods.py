"""根据需求特征做确定性测试方法选择。"""
from __future__ import annotations

import json
import re
from pathlib import Path

from .common import sha256_text
from .lifecycle import seal_artifact

_TIME_THRESHOLD = re.compile(r"\d+(?:\.\d+)?\s*(?:ms|毫秒|毫秒内|秒|s|qps|tps|%)", re.I)
_COUNT_POLICY = re.compile(r"\d+\s*次")
_NUMBERED_TARGET = re.compile(r"\d+(?:\.\d+)?\s*(?:用户|并发|qps|tps|%|毫秒|ms|秒|s)", re.I)


def load_catalog(path: Path) -> dict:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("methods"), list):
        raise ValueError(f"方法目录无效：{path}")
    return data


def _text(requirement: dict) -> str:
    parts = [
        str(requirement.get("title", "")),
        str(requirement.get("description", "")),
        " ".join(str(item) for item in requirement.get("acceptance_criteria", []) or []),
        " ".join(str(item) for item in requirement.get("exceptions", []) or []),
        " ".join(str(item) for item in requirement.get("roles", []) or []),
        " ".join(str(item) for item in requirement.get("inputs", []) or []),
        " ".join(str(item) for item in requirement.get("outputs", []) or []),
        " ".join(str(item) for item in requirement.get("states", []) or []),
    ]
    return " ".join(parts)


def _signals_for(requirement: dict, has_history: bool) -> tuple[set[str], set[str]]:
    text = _text(requirement)
    lower = text.lower()
    signals: set[str] = set()
    provided: set[str] = set()

    if requirement.get("boundaries") or re.search(
        r"不得|至少|最多|不低于|不高于|不能超过|范围|最低|最高|minimum|maximum|[<>≤≥]", text
    ):
        signals.add("boundary")
    if requirement.get("inputs") or re.search(r"输入|参数|字段|金额|数量", text):
        signals.add("inputs")
    if requirement.get("acceptance_criteria"):
        signals.add("criteria")
    if len(requirement.get("inputs", []) or []) >= 3 or re.search(
        r"组合|多参数|多维度", text
    ):
        signals.add("parameters")
    if re.search(r"如果|若|当|并且|或者|否则|and|or", lower):
        signals.add("conditions")
    if len(requirement.get("acceptance_criteria", []) or []) >= 2 or re.search(
        r"流程|步骤|下单|支付|取消|审批", text
    ):
        signals.add("flow")
    if requirement.get("states") or re.search(r"状态|transition|取消|支付", text):
        signals.add("states")
    if requirement.get("roles") or re.search(r"用户|管理员|角色|权限|VIP", text):
        signals.add("roles")
    if re.search(r"数据|字段|唯一|一致|事务|迁移|恢复|幂等", text):
        signals.add("data")
    if requirement.get("exceptions") or re.search(
        r"异常|失败|错误|超时|断网|重试|并发|资源|非法|空", text
    ):
        signals.add("exceptions")
    if re.search(r"超时|timeout", lower):
        signals.add("timeout")
    if re.search(r"断网|网络|network|离线", lower):
        signals.add("network")
    if re.search(r"重试|retry", lower):
        signals.add("retry")
    if re.search(r"并发|同时|冲突|concurrency", lower):
        signals.add("concurrency")
    if re.search(r"资源|配额|容量|内存|磁盘|quota", lower):
        signals.add("resource")
    if re.search(r"恢复|回滚|补偿|rollback|recovery", lower):
        signals.add("recovery")
    if re.search(r"迁移|migration|升级", lower):
        signals.add("migration")
    if re.search(r"性能|响应时间|吞吐|延迟|毫秒|qps|tps", lower):
        signals.add("performance")
    if re.search(r"安全|越权|注入|加密|鉴权|认证", text):
        signals.add("security")
    if re.search(r"可用性|可靠性|故障|宕机|sla", lower):
        signals.add("reliability")
    if re.search(r"兼容|浏览器|设备|版本|平台", text):
        signals.add("compatibility")
    if re.search(r"易用|交互|提示|体验", text):
        signals.add("usability")
    if re.search(r"维护|配置|运维", text):
        signals.add("maintainability")
    if re.search(r"扩展|扩容|规模|并发用户", text):
        signals.add("scalability")
    if re.search(r"日志|监控|指标|追踪|告警", text):
        signals.add("observability")
    if re.search(r"跨模块|接口|依赖|第三方|外部系统", text):
        signals.add("cross_module")
    if requirement.get("priority") == "P0":
        signals.add("high_risk")
    if has_history:
        signals.add("history")

    if _TIME_THRESHOLD.search(text):
        provided.update({"performance_threshold", "timeout_threshold"})
    if _COUNT_POLICY.search(text):
        provided.add("retry_policy")
    if re.search(r"上限|配额|不超过|最多", text):
        provided.add("resource_limit")
    if re.search(r"\d+(?:\.\d+)?%|sla", lower):
        provided.add("availability_target")
    if re.search(r"兼容", text) and re.search(r"浏览器|设备|版本|平台", text):
        provided.add("supported_matrix")
    if _NUMBERED_TARGET.search(text):
        provided.add("load_target")
    if re.search(r"日志|监控|指标|追踪|告警", text):
        provided.add("observability_signal")
    if re.search(r"认证|鉴权|权限|越权", text):
        provided.add("security_requirement")

    return signals, provided


def select_methods(
    requirements: list[dict],
    catalog: dict,
    has_history: bool = False,
) -> dict:
    methods = [
        method
        for method in catalog.get("methods", [])
        if isinstance(method, dict) and method.get("status") == "active"
    ]
    requirement_signals: dict[str, dict] = {}
    provided_by_requirement: dict[str, set[str]] = {}
    signal_requirements: dict[str, list[str]] = {}

    for requirement in requirements:
        if not isinstance(requirement, dict) or not requirement.get("id"):
            continue
        requirement_id = requirement["id"]
        signals, provided = _signals_for(requirement, has_history)
        requirement_signals[requirement_id] = {
            "signals": sorted(signals),
            "provided": sorted(provided),
        }
        provided_by_requirement[requirement_id] = provided
        for signal in signals:
            signal_requirements.setdefault(signal, []).append(requirement_id)

    selected: list[dict] = []
    for method in methods:
        matched = [signal for signal in method.get("signals", []) if signal in signal_requirements]
        if not matched:
            continue
        requirement_ids: list[str] = []
        for signal in matched:
            requirement_ids.extend(signal_requirements.get(signal, []))
        requirement_ids = sorted(set(requirement_ids))
        requires_info = []
        for info in method.get("requires_info", []) or []:
            if not any(info in provided_by_requirement.get(rid, set()) for rid in requirement_ids):
                requires_info.append(info)
        selected.append(
            {
                "id": method["id"],
                "name": method["name"],
                "group": method["group"],
                "rationale": f"命中信号：{', '.join(matched)}",
                "requirement_ids": requirement_ids,
                "confidence": 0.85 if matched else 0.6,
                "requires_info": requires_info,
                "guidance": method.get("guidance", ""),
            }
        )

    if not selected:
        selected = [
            {
                "id": "equivalence-partitioning",
                "name": "等价类划分（Equivalence Partitioning）",
                "group": "functional",
                "rationale": "没有更强信号时采用的基线方法",
                "requirement_ids": sorted(requirement_signals),
                "confidence": 0.5,
                "requires_info": [],
                "guidance": "按预期行为划分输入和条件的等价类。",
            },
            {
                "id": "scenario",
                "name": "场景测试（Scenario Testing）",
                "group": "functional",
                "rationale": "没有更强信号时采用的基线方法",
                "requirement_ids": sorted(requirement_signals),
                "confidence": 0.5,
                "requires_info": [],
                "guidance": "覆盖文档中的主流程和备选流程。",
            },
        ]

    return {
        "methods": selected,
        "requirement_signals": requirement_signals,
        "registered_method_count": len(methods),
    }


def build_method_selection(
    requirements: list[dict],
    catalog: dict,
    has_history: bool,
    project_id: str = "UNKNOWN",
    task_id: str = "UNKNOWN",
    created_at: str = "1970-01-01T00:00:00Z",
) -> dict:
    result = select_methods(requirements, catalog, has_history=has_history)
    return seal_artifact(
        {
            "artifact_id": "METH-SEL-1",
        "artifact_type": "method_selection",
        "schema_version": "1.0",
        "project_id": project_id,
        "task_id": task_id,
        "source_refs": [{"document": "method-catalog@2.0"}],
        "created_by": "atd-tool-plane",
        "created_at": created_at,
        "version": 1,
        "content_hash": sha256_text(
            json.dumps(result, ensure_ascii=False, sort_keys=True)
        ),
        "status": "draft",
        "quality_status": "pending",
        "lineage": [],
        "supersedes": None,
        "methods": result["methods"],
        "requirement_signals": result["requirement_signals"],
        }
    )
