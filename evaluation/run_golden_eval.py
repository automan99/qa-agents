#!/usr/bin/env python3
"""Evaluate run directories against the golden corpus and quality gates.

Expects ``<runs-root>/<sample-id>/artifacts/*.json`` for design samples. This is
the model-backed counterpart to ``run_golden.py``: reference runs are evaluated
here, and real model runs can be dropped into the same layout.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import yaml

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.atd.artifacts import load_run_artifacts
from tools.atd.evaluate import evaluate_run
from tools.atd.gate import check_gate
from tools.atd.validate import schema_for_artifact, validate_artifact

ROOT = Path(__file__).resolve().parents[1]
SCHEMAS = ROOT / "schemas"
DESIGN_GATES = ("G1", "G2", "G3", "G4", "G5")
CHANGE_GATES = ("C-G1", "C-G4")
CHANGE_REQUIRED_ARTIFACTS = (
    "change_ir",
    "impact_ir",
    "test_case_ir",
    "change_set",
    "unaffected_verification",
    "regression_report",
)


def _artifact_errors(artifacts: dict[str, dict]) -> list[str]:
    errors: list[str] = []
    for artifact_type, data in sorted(artifacts.items()):
        try:
            schema = schema_for_artifact(artifact_type, SCHEMAS)
        except ValueError as exc:
            errors.append(str(exc))
            continue
        for error in validate_artifact(data, schema, SCHEMAS):
            errors.append(f"{artifact_type}: {error}")
    return errors


def _load_run_metadata(run_dir: Path) -> dict:
    path = Path(run_dir) / "run.json"
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def requires_obligation_ledger(
    run_metadata: dict, artifacts: dict[str, dict]
) -> bool:
    """v2 运行（显式 profile 或 test_case_ir 2.0）必须带覆盖义务台账。"""
    profile = (
        run_metadata.get("coverage_profile")
        if isinstance(run_metadata, dict)
        else None
    )
    if profile == "legacy":
        return False
    if profile == "obligation-v1":
        return True
    test_case_ir = artifacts.get("test_case_ir")
    return (
        isinstance(test_case_ir, dict)
        and str(test_case_ir.get("schema_version")) == "2.0"
    )


def evaluate_sample(
    sample_id: str, run_dir: Path, thresholds: dict, kind: str = "design"
) -> dict:
    artifacts = load_run_artifacts(run_dir)
    errors = _artifact_errors(artifacts)
    run_metadata = _load_run_metadata(run_dir)
    if kind == "change":
        required = list(CHANGE_REQUIRED_ARTIFACTS)
        gates_to_check = CHANGE_GATES
    else:
        required = list(thresholds.get("required_artifacts", []) or [])
        gates_to_check = DESIGN_GATES
    for artifact_type in required:
        if artifact_type not in artifacts:
            errors.append(f"missing artifact: {artifact_type}")
    if (
        requires_obligation_ledger(run_metadata, artifacts)
        and "coverage_obligation_ir" not in artifacts
        and "coverage_obligation_ir" not in required
    ):
        errors.append(
            "missing artifact: coverage_obligation_ir"
            "（v2 运行必须提供覆盖义务台账）"
        )

    gate_artifacts = dict(artifacts)
    if run_metadata:
        # 让门禁读取 run.json 的 coverage_profile（legacy 跳过 v2 规则）。
        gate_artifacts["run"] = run_metadata

    gates: dict[str, str] = {}
    for gate in gates_to_check:
        result = check_gate(gate, gate_artifacts)
        gates[gate] = result["status"]
        if result["status"] != "pass":
            errors.append(
                f"{gate}: " + "; ".join(result.get("blockers", []))
            )

    metrics: dict = {}
    if kind != "change":
        evaluation = evaluate_run(run_dir, thresholds)
        metrics = evaluation.get("metrics", {})
        errors.extend(evaluation.get("failures", []))

    return {
        "status": "pass" if not errors else "fail",
        "kind": kind,
        "run_dir": str(run_dir),
        "gates": gates,
        "metrics": metrics,
        "errors": errors,
    }


def run_evaluation(
    corpus_path: Path,
    runs_root: Path,
    thresholds: dict,
    samples: list[str] | None = None,
    require_all: bool = False,
) -> dict:
    corpus = yaml.safe_load(Path(corpus_path).read_text(encoding="utf-8"))
    wanted = set(samples or [])
    details: dict[str, dict] = {}
    errors: list[str] = []
    skipped: list[str] = []
    evaluated = 0

    known = {entry["id"] for entry in corpus.get("samples", []) or []}
    for missing in sorted(wanted - known):
        errors.append(f"unknown sample: {missing}")

    for entry in corpus.get("samples", []) or []:
        sample_id = entry.get("id")
        kind = entry.get("kind")
        if kind not in ("design", "change") or not sample_id:
            continue
        if wanted and sample_id not in wanted:
            continue
        run_dir = Path(runs_root) / sample_id
        if not run_dir.is_dir():
            if wanted or require_all:
                errors.append(f"{sample_id}: missing run directory {run_dir}")
            else:
                skipped.append(sample_id)
            continue
        detail = evaluate_sample(sample_id, run_dir, thresholds, kind=kind)
        details[sample_id] = detail
        evaluated += 1
        errors.extend(f"{sample_id}: {error}" for error in detail["errors"])

    return {
        "status": "pass" if not errors else "fail",
        "corpus": str(corpus_path),
        "runs_root": str(runs_root),
        "evaluated": evaluated,
        "skipped": skipped,
        "details": details,
        "errors": errors,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="评估黄金运行目录"
    )
    parser.add_argument(
        "--corpus",
        default=str(ROOT / "evaluation" / "golden-dataset" / "corpus.yaml"),
    )
    parser.add_argument("--runs-root", required=True)
    parser.add_argument(
        "--thresholds", default=str(ROOT / "evaluation" / "thresholds.json")
    )
    parser.add_argument("--sample", action="append")
    parser.add_argument("--require-all", action="store_true")
    parser.add_argument("--out")
    args = parser.parse_args(argv)

    thresholds = json.loads(
        Path(args.thresholds).read_text(encoding="utf-8")
    )
    report = run_evaluation(
        Path(args.corpus),
        Path(args.runs_root),
        thresholds,
        samples=args.sample,
        require_all=args.require_all,
    )
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0 if report["status"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
