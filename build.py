#!/usr/bin/env python3
"""Build host packages from the canonical ATD assets."""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
from pathlib import Path

import yaml

from tools.atd.versions import load_versions
from tools.atd.workflow_gen import write_dsh_workflow

ROOT = Path(__file__).resolve().parent
PLUGIN_NAME = "atd-test-design"
VERSIONS = load_versions()
VERSION = VERSIONS.get("adapter_claude_code", "0.1.0")

COPY_DIRS = (
    "schemas",
    "skills",
    "rules",
    "methods",
    "experience",
    "coverage",
    "orchestration",
    "tools",
    "runtime/contracts",
    "runtime/profiles",
    "runtime/capabilities",
)

AGENT_TOOLS = "Read, Write"


def copy_tree(source: Path, target: Path) -> None:
    if not source.exists():
        return
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(
        source,
        target,
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "*.tmp"),
    )


def _npm_install_if_missing(directory: Path) -> None:
    if (directory / "node_modules").exists():
        return
    subprocess.run(["npm", "ci"], cwd=directory, check=True)


def build_console(repo_root: Path) -> Path:
    console = repo_root / "console"
    web = console / "web"
    _npm_install_if_missing(console)
    _npm_install_if_missing(web)
    subprocess.run(["npm", "run", "build"], cwd=console, check=True)
    subprocess.run(["npm", "run", "build"], cwd=web, check=True)
    return console


def copy_console(repo_root: Path, target: Path) -> None:
    console = build_console(repo_root)
    destination = target / "console"
    if destination.exists():
        shutil.rmtree(destination)
    destination.mkdir(parents=True, exist_ok=True)
    shutil.copy2(console / "dist" / "main.js", destination / "main.js")
    copy_tree(console / "web" / "dist", destination / "web" / "dist")
    shutil.copy2(console / "package.json", destination / "package.json")


def render_agent(profile_path: Path) -> str:
    profile = yaml.safe_load(profile_path.read_text(encoding="utf-8"))
    agent = profile["agent"]
    prompt_path = ROOT / "runtime" / "prompts" / f"{agent['id']}.md"
    prompt = prompt_path.read_text(encoding="utf-8")
    description = agent.get("name", agent["id"])
    raw_tools = agent.get("tools") or ["Read", "Write"]
    tools_line = (
        ", ".join(raw_tools) if isinstance(raw_tools, list) else str(raw_tools)
    )
    return (
        "---\n"
        f"name: {agent['id']}\n"
        f"description: {description}\n"
        f"tools: {tools_line}\n"
        "---\n\n"
        f"{prompt}\n"
    )


def build_claude_code(repo_root: Path, dist_dir: Path) -> Path:
    target = dist_dir / "claude-code"
    if target.exists():
        shutil.rmtree(target)
    (target / ".claude-plugin").mkdir(parents=True, exist_ok=True)

    manifest = {
        "name": PLUGIN_NAME,
        "version": VERSION,
        "description": "ATD 测试设计与变更保障插件（M4）。",
        "author": {"name": "ATD Engine"},
    }
    (target / ".claude-plugin" / "plugin.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    copy_tree(repo_root / "packaging" / "claude-code" / "commands", target / "commands")
    copy_tree(repo_root / "packaging" / "claude-code" / "hooks", target / "hooks")

    agents_dir = target / "agents"
    agents_dir.mkdir(parents=True, exist_ok=True)
    for profile_path in sorted((repo_root / "runtime" / "profiles").glob("*.agent.yaml")):
        agent_name = profile_path.name.removesuffix(".agent.yaml")
        (agents_dir / f"{agent_name}.md").write_text(
            render_agent(profile_path), encoding="utf-8"
        )

    for relative in COPY_DIRS:
        copy_tree(repo_root / relative, target / relative)

    copy_console(repo_root, target)

    return target


def build_dsh(repo_root: Path, dist_dir: Path) -> Path:
    target = dist_dir / "dsh"
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True, exist_ok=True)

    for entry in (
        "index.js",
        "workflow-tool.js",
        "lib",
        "workflows",
        "cordis.patch.yml",
        "README.md",
        "OPEN-QUESTIONS.md",
    ):
        source = repo_root / "packaging" / "dsh" / entry
        destination = target / entry
        if source.is_dir():
            copy_tree(source, destination)
        else:
            shutil.copy2(source, destination)

    package = json.loads(
        (repo_root / "packaging" / "dsh" / "package.json").read_text(
            encoding="utf-8"
        )
    )
    package["version"] = VERSIONS.get("adapter_dsh", "0.0.0-candidate")
    (target / "package.json").write_text(
        json.dumps(package, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    for relative in COPY_DIRS + ("runtime/prompts", "templates"):
        copy_tree(repo_root / relative, target / relative)

    for name in ("requirements.txt", "requirements-optional.txt"):
        requirements = repo_root / name
        if requirements.exists():
            shutil.copy2(requirements, target / name)

    for dag_name in ("first-design", "change"):
        write_dsh_workflow(
            repo_root / "orchestration" / "dag" / f"{dag_name}.yaml",
            target / "workflows" / f"{dag_name}.candidate.yaml",
        )

    copy_console(repo_root, target)

    return target


def main() -> int:
    parser = argparse.ArgumentParser(description="Build ATD host packages")
    parser.add_argument(
        "--target", choices=["claude-code", "dsh", "all"], default="all"
    )
    parser.add_argument("--out", default="dist")
    args = parser.parse_args()

    dist_dir = Path(args.out)
    dist_dir.mkdir(parents=True, exist_ok=True)

    if args.target in ("claude-code", "all"):
        built = build_claude_code(ROOT, dist_dir)
        print(f"built: {built}")
    if args.target in ("dsh", "all"):
        built = build_dsh(ROOT, dist_dir)
        print(f"built: {built}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
