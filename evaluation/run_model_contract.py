#!/usr/bin/env python3
"""Validate recorded model/agent responses against the artifact contract.

The recording is synthetic (``live_model_verified: false``). Once real model
responses are captured, point ``--responses`` at them and update the manifest;
no code change is required.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import yaml

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.atd.model_output import validate_model_output

ROOT = Path(__file__).resolve().parents[1]


def run_contract(
    manifest_path: Path, responses_dir: Path | None = None
) -> dict:
    manifest_path = Path(manifest_path)
    manifest = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
    if responses_dir is None:
        configured = manifest.get("responses_dir")
        responses_dir = (
            manifest_path.parent / configured
            if configured
            else manifest_path.parent / "recorded"
        )
    responses_dir = Path(responses_dir)
    errors: list[str] = []
    results: list[dict] = []
    listed: set[str] = set()

    for entry in manifest.get("responses", []) or []:
        name = entry.get("file")
        if not name:
            errors.append("manifest response missing file")
            continue
        listed.add(name)
        path = responses_dir / name
        if not path.is_file():
            errors.append(f"missing response: {name}")
            continue
        result = validate_model_output(path, entry.get("artifact_type"))
        result["artifact_type"] = entry.get("artifact_type")
        results.append(result)
        if result["status"] != "pass":
            errors.extend(f"{name}: {error}" for error in result["errors"])

    for path in sorted(responses_dir.glob("*.json")):
        if path.name not in listed:
            errors.append(f"unlisted response: {path.name}")

    return {
        "status": "pass" if not errors else "fail",
        "provenance": manifest.get("provenance"),
        "live_model_verified": bool(manifest.get("live_model_verified")),
        "agent": manifest.get("agent"),
        "validated": len(results),
        "results": results,
        "errors": errors,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Validate recorded model responses"
    )
    parser.add_argument(
        "--manifest",
        default=str(ROOT / "evaluation" / "model-fixtures" / "manifest.yaml"),
    )
    parser.add_argument(
        "--responses-dir",
        help="Override the directory containing the recorded JSON responses",
    )
    parser.add_argument("--out")
    args = parser.parse_args(argv)

    report = run_contract(
        Path(args.manifest),
        Path(args.responses_dir) if args.responses_dir else None,
    )
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0 if report["status"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
