"""把 ATD 运行/基线路径限制在允许列表内的 pre-tool-use 防护。

从 stdin 读取一份 hook payload，并输出宿主特定的决策。未设置 ``ATD_ALLOWED_ROOTS`` 时，防护放行一切，以保证本地直接使用不受影响。

Claude Code payload：``{"tool_name": ..., "tool_input": {...}}``。
DSH payload 采用相同形状；未知宿主形状一律放行。"""
from __future__ import annotations

import argparse
import json
import shlex
import sys
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from tools.atd.security import check_path
else:
    from .security import check_path

PATH_FLAGS = {
    "--run-dir",
    "--baseline-dir",
    "--baseline",
    "--root",
    "--out",
    "--artifact",
    "--report",
}
DIRECT_PATH_KEYS = ("file_path", "path", "notebook_path", "target_file")


def _looks_like_atd_path(value: str) -> bool:
    parts = Path(value).parts
    return ".atd" in parts or any(
        part in ("runs", "baselines") and ".atd" in parts for part in parts
    )


def _bash_paths(command: str) -> list[str]:
    try:
        tokens = shlex.split(command)
    except ValueError:
        tokens = command.split()
    paths: list[str] = []
    index = 0
    while index < len(tokens):
        token = tokens[index]
        if token in PATH_FLAGS and index + 1 < len(tokens):
            paths.append(tokens[index + 1])
            index += 2
            continue
        if "=" in token and token.split("=", 1)[0] in PATH_FLAGS:
            paths.append(token.split("=", 1)[1])
        index += 1
    return paths


def candidate_paths(tool_name: str, tool_input: dict) -> list[str]:
    if not isinstance(tool_input, dict):
        return []
    if tool_name == "Bash":
        command = tool_input.get("command")
        return _bash_paths(command) if isinstance(command, str) else []

    paths: list[str] = []
    for key in DIRECT_PATH_KEYS:
        value = tool_input.get(key)
        if isinstance(value, str) and _looks_like_atd_path(value):
            paths.append(value)
    return paths


def evaluate_tool_input(tool_name: str, tool_input: dict) -> dict:
    errors: list[str] = []
    for path in candidate_paths(tool_name, tool_input):
        errors.extend(check_path(path, "工具路径"))
    if errors:
        return {"decision": "deny", "reason": "; ".join(errors)}
    return {"decision": "allow", "reason": ""}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="ATD 工具调用前路径防护")
    parser.add_argument(
        "--host", choices=["claude-code", "dsh"], default="claude-code"
    )
    args = parser.parse_args(argv)

    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, OSError):
        print("{}")
        return 0

    tool_name = payload.get("tool_name") or payload.get("tool") or ""
    tool_input = (
        payload.get("tool_input")
        or payload.get("input")
        or payload.get("args")
        or {}
    )
    result = evaluate_tool_input(str(tool_name), tool_input)

    if result["decision"] == "deny":
        if args.host == "claude-code":
            print(
                json.dumps(
                    {
                        "hookSpecificOutput": {
                            "hookEventName": "PreToolUse",
                            "permissionDecision": "deny",
                            "permissionDecisionReason": result["reason"],
                        }
                    }
                )
            )
        else:
            print(json.dumps({"decision": "deny", "reason": result["reason"]}))
        return 0

    print("{}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
