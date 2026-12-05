"""从运行状态生成对话进度卡。"""
from __future__ import annotations

import json
from pathlib import Path

from .status import build_run_status

GATE_PHASES = {
    "G1": "A1",
    "G2": "A3",
    "G3": "A5",
    "G4": "A8",
    "G5": "A9",
    "C-G1": "C2",
    "C-G4": "C6",
}

GATE_ORDER = {
    "first-design": ("G1", "G2", "G3", "G4", "G5"),
    "change": ("C-G1", "C-G4"),
}

SYMBOLS = {
    "pass": "✓",
    "fail": "✗",
    "running": "进行中",
    "pending": "待定",
}


def load_console_info(run_dir: Path) -> dict | None:
    """读取 <root>/console.json；缺失或损坏返回 None。"""
    try:
        root = Path(run_dir).parents[3]
        data = json.loads((root / "console.json").read_text(encoding="utf-8"))
    except (IndexError, OSError, ValueError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict):
        return None
    port = data.get("port")
    token = data.get("token")
    if not isinstance(port, int) or not isinstance(token, str) or not token:
        return None
    return {"port": port, "token": token}


def _gate_status(
    gate: str,
    recorded: str | None,
    phases: dict,
) -> str:
    if recorded in ("pass", "passed"):
        return "pass"
    if recorded in ("fail", "failed"):
        return "fail"
    phase = GATE_PHASES.get(gate)
    if phase and phases.get(phase, {}).get("status") == "running":
        return "running"
    return "pending"


def build_run_card(
    run_dir: Path,
    console_info: dict | None = None,
) -> dict:
    status = build_run_status(Path(run_dir))
    dag = status.get("dag", "first-design")
    order = GATE_ORDER.get(dag, GATE_ORDER["first-design"])
    phases = status.get("phases", {})
    recorded = status.get("gates", {})
    gates = {
        gate: _gate_status(gate, recorded.get(gate), phases) for gate in order
    }
    progress = status.get("progress", {})
    info = console_info or {}
    console_url = None
    if info.get("port") and info.get("token"):
        console_url = (
            f"http://127.0.0.1:{info['port']}/runs/"
            f"{status['project_id']}/{status['run_id']}?token={info['token']}"
        )
    return {
        "run_id": status["run_id"],
        "project_id": status["project_id"],
        "dag": dag,
        "phase": status.get("current_phase"),
        "modules_finished": progress.get("finished_modules", 0),
        "modules_total": progress.get("total_modules", 0),
        "pending_decisions": len(status.get("pending_decisions", [])),
        "gates": gates,
        "console_url": console_url,
    }


def render_run_card(card: dict) -> str:
    phase = card.get("phase") or "无活动阶段"
    gate_line = " · ".join(
        f"{gate} {SYMBOLS.get(status, status)}"
        for gate, status in card.get("gates", {}).items()
    )
    if card.get("console_url"):
        link = (
            f"控制台：{card['console_url']}"
            "（或运行 `/atd-test-design:console`）"
        )
    else:
        link = "控制台未启动，运行 `/atd-test-design:console` 打开。"
    return "\n".join(
        [
            f"**{card['run_id']} · {phase}** — 模块 "
            f"{card['modules_finished']}/{card['modules_total']}，"
            f"待决策 {card['pending_decisions']}",
            gate_line,
            link,
        ]
    )
