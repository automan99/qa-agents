#!/usr/bin/env node
/** 按质量阈值评估一次运行目录。 */
import { join } from 'node:path';

import { loadJson, pyFloat, pyJsonDumps, writeJsonAtomic } from '../tools/atd/common.js';
import { evaluate_run } from '../tools/atd/evaluate.js';

const FLOAT_METRICS = [
  'requirement_coverage',
  'test_point_coverage',
  'business_rule_coverage',
  'acceptance_criteria_coverage',
  'duplicate_rate',
  'unsupported_assumption_rate',
  'traceability_completeness',
  'obligation_disposition_completeness',
  'point_obligation_coverage',
  'obligation_evidence_coverage',
  'tuple_coverage',
  'risk_coverage_weighted',
  'risk_closure_weighted',
  'critical_obligation_evidence_coverage',
  'case_quality_machine_checks_pass_rate',
];

function markMetricFloats(metrics: Record<string, unknown>): void {
  for (const key of FLOAT_METRICS) {
    const value = metrics[key];
    if (typeof value === 'number' && Number.isInteger(value)) {
      metrics[key] = pyFloat(value);
    }
  }
}

function usage(): never {
  console.error('usage: run_eval.ts --run-dir RUN_DIR --thresholds THRESHOLDS');
  process.exit(2);
}

function take(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined) usage();
  return value;
}

function main(argv: string[]): number {
  let runDir: string | null = null;
  let thresholdsPath: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '-h' || flag === '--help') {
      console.log(
        'usage: run_eval.ts --run-dir RUN_DIR --thresholds THRESHOLDS',
      );
      return 0;
    }
    if (flag === '--run-dir') {
      runDir = take(argv, index, flag);
      index += 1;
    } else if (flag.startsWith('--run-dir=')) {
      runDir = flag.slice('--run-dir='.length);
    } else if (flag === '--thresholds') {
      thresholdsPath = take(argv, index, flag);
      index += 1;
    } else if (flag.startsWith('--thresholds=')) {
      thresholdsPath = flag.slice('--thresholds='.length);
    } else {
      usage();
    }
  }
  if (runDir === null || thresholdsPath === null) usage();

  const thresholds = loadJson(thresholdsPath);
  const result = evaluate_run(runDir, thresholds);
  const metrics = result['metrics'];
  if (typeof metrics === 'object' && metrics !== null) {
    markMetricFloats(metrics as Record<string, unknown>);
  }
  writeJsonAtomic(join(runDir, 'final', 'eval-report.json'), result);
  console.log(pyJsonDumps(result, { indent: 2 }));
  return result['status'] === 'pass' ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
