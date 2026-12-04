#!/usr/bin/env python3
"""Check a run directory against the M0 conformance invariants."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.atd.common import load_json
from tools.atd.gate import check_gate
from tools.atd.traceability import build_traceability
from tools.atd.validate import schema_for_artifact, validate_artifact

ROOT = Path(__file__).resolve().parents[1]
SCHEMAS_DIR = ROOT / "schemas"
INVARIANTS = ROOT / "conformance" / "expected" / "invariants.json"


def load_artifacts(run_dir: Path) -> dict[str, dict]:
    artifacts: dict[str, dict] = {}
    for path in sorted((run_dir / "artifacts").glob("*.json")):
        try:
            data = load_json(path)
        except Exception:
            continue
        artifact_type = data.get("artifact_type")
        if artifact_type and artifact_type != "traceability":
            artifacts.setdefault(artifact_type, data)
    return artifacts


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", required=True)
    args = parser.parse_args()

    run_dir = Path(args.run_dir)
    invariants = load_json(INVARIANTS)
    artifacts = load_artifacts(run_dir)
    problems: list[str] = []

    for artifact_type in invariants["required_artifacts"]:
        if artifact_type not in artifacts:
            problems.append(f"missing artifact: {artifact_type}")

    for artifact_type, data in artifacts.items():
        try:
            schema = schema_for_artifact(artifact_type, SCHEMAS_DIR)
        except ValueError as exc:
            problems.append(str(exc))
            continue
        for error in validate_artifact(data, schema, SCHEMAS_DIR):
            problems.append(f"{artifact_type}: {error}")

    traceability = build_traceability(artifacts)
    if invariants["traceability"].get("require_no_orphan_cases"):
        for case_id in traceability["orphans"]["test_cases"]:
            problems.append(f"orphan test case: {case_id}")

    g1 = check_gate("G1", artifacts)
    if g1["status"] != invariants["expected_gate_g1"]:
        problems.append(
            f"G1 expected {invariants['expected_gate_g1']}, got {g1['status']}"
        )

    result = {
        "fixture": invariants["fixture_id"],
        "run_dir": str(run_dir),
        "g1": g1["status"],
        "traceability": traceability["coverage"],
        "problems": problems,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not problems else 1


if __name__ == "__main__":
    raise SystemExit(main())
