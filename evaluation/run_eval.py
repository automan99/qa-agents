#!/usr/bin/env python3
"""Evaluate a run directory against thresholds."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools.atd.common import load_json, write_json_atomic
from tools.atd.evaluate import evaluate_run


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", required=True)
    parser.add_argument("--thresholds", required=True)
    args = parser.parse_args()

    run_dir = Path(args.run_dir)
    thresholds = load_json(Path(args.thresholds))
    result = evaluate_run(run_dir, thresholds)
    write_json_atomic(run_dir / "final" / "eval-report.json", result)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
