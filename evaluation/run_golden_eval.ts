#!/usr/bin/env node
/** 对照黄金语料与质量门禁评估运行目录。 */
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse as parseYaml } from 'yaml';

import { loadRunArtifacts } from '../tools/atd/artifacts.js';
import { pyFloat, pyJsonDumps } from '../tools/atd/common.js';
import { evaluate_run } from '../tools/atd/evaluate.js';
import { check_gate } from '../tools/atd/gate.js';
import { schemaForArtifact, validateArtifact } from '../tools/atd/validate.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMAS = join(ROOT, 'schemas');
const DESIGN_GATES = ['G1', 'G2', 'G3', 'G4', 'G5'];
const CHANGE_GATES = ['C-G1', 'C-G4'];
const CHANGE_REQUIRED_ARTIFACTS = [
  'change_ir',
  'impact_ir',
  'test_case_ir',
  'change_set',
  'unaffected_verification',
  'regression_report',
];

type Obj = Record<string, unknown>;

/** Python 的 metrics 里这些比率字段始终是 float，整数值也要输出 `1.0`。 */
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

function markMetricFloats(metrics: Obj): void {
  for (const key of FLOAT_METRICS) {
    const value = metrics[key];
    if (typeof value === 'number' && Number.isInteger(value)) {
      metrics[key] = pyFloat(value);
    }
  }
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asObj(value: unknown): Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Obj)
    : {};
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function artifactErrors(artifacts: Record<string, Obj>): string[] {
  const errors: string[] = [];
  for (const artifactType of Object.keys(artifacts).sort()) {
    let schema: string;
    try {
      schema = schemaForArtifact(artifactType, SCHEMAS);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      continue;
    }
    for (const error of validateArtifact(artifacts[artifactType], schema, SCHEMAS)) {
      errors.push(`${artifactType}: ${error}`);
    }
  }
  return errors;
}

function loadRunMetadata(runDir: string): Obj {
  const path = join(runDir, 'run.json');
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return asObj(data);
  } catch {
    return {};
  }
}

export function requiresObligationLedger(
  runMetadata: Obj,
  artifacts: Record<string, Obj>,
): boolean {
  const profile = runMetadata['coverage_profile'];
  if (profile === 'legacy') return false;
  if (profile === 'obligation-v1') return true;
  const testCaseIr = artifacts['test_case_ir'];
  return (
    testCaseIr !== undefined &&
    String(testCaseIr['schema_version'] ?? '') === '2.0'
  );
}

export function evaluateSample(
  sampleId: string,
  runDir: string,
  thresholds: Obj,
  kind = 'design',
): Obj {
  const artifacts = loadRunArtifacts(runDir);
  const errors = artifactErrors(artifacts);
  const runMetadata = loadRunMetadata(runDir);
  let required: string[];
  let gatesToCheck: string[];
  if (kind === 'change') {
    required = [...CHANGE_REQUIRED_ARTIFACTS];
    gatesToCheck = CHANGE_GATES;
  } else {
    required = list(thresholds['required_artifacts']).map(String);
    gatesToCheck = DESIGN_GATES;
  }
  for (const artifactType of required) {
    if (!(artifactType in artifacts)) {
      errors.push(`missing artifact: ${artifactType}`);
    }
  }
  if (
    requiresObligationLedger(runMetadata, artifacts) &&
    !('coverage_obligation_ir' in artifacts) &&
    !required.includes('coverage_obligation_ir')
  ) {
    errors.push(
      'missing artifact: coverage_obligation_ir' +
        '（v2 运行必须提供覆盖义务台账）',
    );
  }

  const gateArtifacts: Record<string, Obj> = { ...artifacts };
  if (Object.keys(runMetadata).length > 0) {
    // 让门禁读取 run.json 的 coverage_profile（legacy 跳过 v2 规则）。
    gateArtifacts['run'] = runMetadata;
  }

  const gates: Record<string, string> = {};
  for (const gate of gatesToCheck) {
    const result = check_gate(gate, gateArtifacts);
    gates[gate] = String(result['status']);
    if (result['status'] !== 'pass') {
      errors.push(
        `${gate}: ` + list(result['blockers']).map(String).join('; '),
      );
    }
  }

  let metrics: Obj = {};
  if (kind !== 'change') {
    const evaluation = evaluate_run(runDir, thresholds);
    metrics = asObj(evaluation['metrics']);
    markMetricFloats(metrics);
    errors.push(...list(evaluation['failures']).map(String));
  }

  return {
    status: errors.length === 0 ? 'pass' : 'fail',
    kind,
    run_dir: runDir,
    gates,
    metrics,
    errors,
  };
}

export function runEvaluation(
  corpusPath: string,
  runsRoot: string,
  thresholds: Obj,
  samples: string[] | null = null,
  requireAll = false,
): Obj {
  const corpus = asObj(parseYaml(readFileSync(corpusPath, 'utf8')));
  const wanted = new Set(samples ?? []);
  const details: Obj = {};
  const errors: string[] = [];
  const skipped: string[] = [];
  let evaluated = 0;

  const corpusSamples = list(corpus['samples']).map(asObj);
  const known = new Set(corpusSamples.map((entry) => String(entry['id'])));
  for (const missing of [...wanted].sort()) {
    if (!known.has(missing)) errors.push(`unknown sample: ${missing}`);
  }

  for (const entry of corpusSamples) {
    const sampleId = entry['id'];
    const kind = entry['kind'];
    if (
      (kind !== 'design' && kind !== 'change') ||
      sampleId === undefined ||
      sampleId === null
    ) {
      continue;
    }
    const id = String(sampleId);
    if (wanted.size > 0 && !wanted.has(id)) continue;
    const runDir = join(runsRoot, id);
    if (!isDirectory(runDir)) {
      if (wanted.size > 0 || requireAll) {
        errors.push(`${id}: missing run directory ${runDir}`);
      } else {
        skipped.push(id);
      }
      continue;
    }
    const detail = evaluateSample(id, runDir, thresholds, String(kind));
    details[id] = detail;
    evaluated += 1;
    errors.push(
      ...list(detail['errors']).map((error) => `${id}: ${String(error)}`),
    );
  }

  return {
    status: errors.length === 0 ? 'pass' : 'fail',
    corpus: corpusPath,
    runs_root: runsRoot,
    evaluated,
    skipped,
    details,
    errors,
  };
}

function main(argv: string[]): number {
  let corpusPath = join(ROOT, 'evaluation', 'golden-dataset', 'corpus.yaml');
  let runsRoot: string | null = null;
  let thresholdsPath = join(ROOT, 'evaluation', 'thresholds.json');
  const samples: string[] = [];
  let requireAll = false;
  let out: string | null = null;

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const next = (): string | null => {
      const value = argv[index + 1];
      return value === undefined ? null : value;
    };
    if (flag === '-h' || flag === '--help') {
      console.log(
        'usage: run_golden_eval.ts --runs-root RUNS_ROOT ' +
          '[--corpus CORPUS] [--thresholds THRESHOLDS] ' +
          '[--sample ID]... [--require-all] [--out OUT]',
      );
      return 0;
    }
    if (flag === '--corpus') {
      const value = next();
      if (value === null) return 2;
      corpusPath = value;
      index += 1;
    } else if (flag.startsWith('--corpus=')) {
      corpusPath = flag.slice('--corpus='.length);
    } else if (flag === '--runs-root') {
      const value = next();
      if (value === null) return 2;
      runsRoot = value;
      index += 1;
    } else if (flag.startsWith('--runs-root=')) {
      runsRoot = flag.slice('--runs-root='.length);
    } else if (flag === '--thresholds') {
      const value = next();
      if (value === null) return 2;
      thresholdsPath = value;
      index += 1;
    } else if (flag.startsWith('--thresholds=')) {
      thresholdsPath = flag.slice('--thresholds='.length);
    } else if (flag === '--sample') {
      const value = next();
      if (value === null) return 2;
      samples.push(value);
      index += 1;
    } else if (flag.startsWith('--sample=')) {
      samples.push(flag.slice('--sample='.length));
    } else if (flag === '--require-all') {
      requireAll = true;
    } else if (flag === '--out') {
      const value = next();
      if (value === null) return 2;
      out = value;
      index += 1;
    } else if (flag.startsWith('--out=')) {
      out = flag.slice('--out='.length);
    } else {
      return 2;
    }
  }
  if (runsRoot === null) {
    console.error('run_golden_eval.ts: error: --runs-root is required');
    return 2;
  }

  const thresholds = JSON.parse(readFileSync(thresholdsPath, 'utf8')) as Obj;
  const report = runEvaluation(
    corpusPath,
    runsRoot,
    thresholds,
    samples.length > 0 ? samples : null,
    requireAll,
  );
  const text = pyJsonDumps(report, { indent: 2 });
  if (out) writeFileSync(out, text + '\n', 'utf8');
  console.log(text);
  return report['status'] === 'pass' ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
