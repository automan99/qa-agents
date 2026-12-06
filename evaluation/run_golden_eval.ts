#!/usr/bin/env node
/** 对照黄金语料与质量门禁评估运行目录。 */
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse as parseYaml } from 'yaml';

import { loadRunArtifacts } from '../tools/atd/artifacts.js';
import { pyFloat, pyJsonDumps, sha256File } from '../tools/atd/common.js';
import { evaluate_run } from '../tools/atd/evaluate.js';
import { check_gate } from '../tools/atd/gate.js';
import { safeJoinWithin } from '../tools/atd/security.js';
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
const AUTOMATION_GATES = ['E-G1', 'E-G2', 'E-G3', 'E-G4', 'E-G5'];
const AUTOMATION_REQUIRED_ARTIFACTS = [
  'test_case_ir',
  'automation_design_ir',
  'keyword_ir',
  'automation_plan_ir',
  'code_manifest',
  'preflight_report_ir',
  'execution_report_ir',
  'flake_report_ir',
  'automation_review_report',
  'automation_coverage_ir',
];
/** 参考运行允许缺失的自动化产物：缺失降级为警告，不阻断契约层。 */
const AUTOMATION_OPTIONAL_ARTIFACTS = new Set([
  'preflight_report_ir',
  'flake_report_ir',
]);
const BASELINE_MANIFEST = 'automation-baseline-manifest.json';
const DEFAULT_CODE_ROOT = join('workspace', 'code');
const MOCK_ADAPTER_PREFIX = 'mock';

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

function readJsonIfPresent(path: string): Obj | null {
  try {
    return asObj(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return null;
  }
}

function fileSha256(path: string): string | null {
  try {
    return statSync(path).isFile() ? sha256File(path) : null;
  } catch {
    return null;
  }
}

/**
 * 自动化门禁结果取自 `gates/<gate>.json`，回退 run.json 的 `gates`。
 * 与设计门禁不同，这里消费已记录的封存结果，而不是重算。
 */
function automationGateResults(
  runDir: string,
  runMetadata: Obj,
  errors: string[],
): Record<string, string> {
  const gates: Record<string, string> = {};
  const recorded = asObj(runMetadata['gates']);
  for (const gate of AUTOMATION_GATES) {
    const gateFile = readJsonIfPresent(join(runDir, 'gates', `${gate}.json`));
    let status: string | null = null;
    let blockers: unknown[] = [];
    if (gateFile !== null && typeof gateFile['status'] === 'string') {
      status = gateFile['status'];
      blockers = list(gateFile['blockers']);
    } else if (typeof recorded[gate] === 'string') {
      status = recorded[gate] as string;
    }
    gates[gate] = status ?? 'missing';
    if (status !== 'pass') {
      const detail =
        blockers.length > 0
          ? blockers.map(String).join('; ')
          : (status ?? 'missing');
      errors.push(`${gate}: ${detail}`);
    }
  }
  return gates;
}

/** 每个 code-manifest 文件的磁盘哈希必须等于清单声明的 content_hash。 */
function verifyAutomationCodeHashes(
  runDir: string,
  artifacts: Record<string, Obj>,
  errors: string[],
): void {
  const manifest = artifacts['code_manifest'];
  if (manifest === undefined) return; // 缺失已由必需产物检查报告。
  const declaredRoot = manifest['code_root'];
  const rootRelative =
    typeof declaredRoot === 'string' && declaredRoot.trim() !== ''
      ? declaredRoot
      : DEFAULT_CODE_ROOT;
  const codeRoot = safeTarget(
    runDir,
    rootRelative,
    'code_root escapes run dir',
    errors,
  );
  if (codeRoot === null) return;
  for (const entry of list(manifest['artifacts'])) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      errors.push('code-manifest entry is not an object');
      continue;
    }
    const row = entry as Obj;
    const relative = row['path'];
    if (typeof relative !== 'string' || relative.trim() === '') {
      errors.push('code-manifest entry missing path');
      continue;
    }
    const target = safeTarget(
      codeRoot,
      relative,
      'code-manifest path escapes code root',
      errors,
    );
    if (target === null) continue;
    const expected = row['content_hash'];
    const actual = fileSha256(target);
    if (
      typeof expected !== 'string' ||
      expected.trim() === '' ||
      actual === null ||
      actual !== expected
    ) {
      errors.push(`code hash mismatch: ${relative}`);
    }
  }
}

/** 安全拼接：越过 root 的 manifest 路径记录错误并返回 null。 */
function safeTarget(
  root: string,
  relative: string,
  label: string,
  errors: string[],
): string | null {
  try {
    return safeJoinWithin(root, relative);
  } catch {
    errors.push(`${label}: ${relative}`);
    return null;
  }
}

/**
 * 自动化运行必须锚定封存的 `automation-baseline-manifest.json`，不能把
 * `code-manifest.json` 单独当作权威：协同篡改（改代码后同步改清单哈希）
 * 只有与封存基线比对才能发现。
 *
 * - `files[]` 的每个路径（产物与代码）与磁盘 sha256 比对；
 * - `code_files[]` 的每个代码文件与磁盘 sha256 比对。
 *
 * `baselineDir` 仅用于定位封存 manifest；manifest 中的路径是运行目录布局
 * 相对路径，必须对 `runDir` 下的实际文件取哈希，不能用封存副本自证。
 */
function verifyAutomationBaseline(
  runDir: string,
  artifacts: Record<string, Obj>,
  errors: string[],
  baselineDir: string,
): void {
  const baseline = readJsonIfPresent(join(baselineDir, BASELINE_MANIFEST));
  if (baseline === null) {
    errors.push(`missing ${BASELINE_MANIFEST}`);
    return;
  }

  for (const item of list(baseline['files'])) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      errors.push('baseline manifest files entry is not an object');
      continue;
    }
    const entry = item as Obj;
    const relative = entry['path'];
    if (typeof relative !== 'string' || relative.trim() === '') {
      errors.push('baseline manifest files entry missing path');
      continue;
    }
    const target = safeTarget(
      runDir,
      relative,
      'baseline file path escapes run dir',
      errors,
    );
    if (target === null) continue;
    const expected = entry['sha256'];
    const actual = fileSha256(target);
    if (
      typeof expected !== 'string' ||
      expected.trim() === '' ||
      actual === null ||
      actual !== expected
    ) {
      errors.push(`baseline file hash mismatch: ${relative}`);
    }
  }

  const manifest = artifacts['code_manifest'];
  const declaredRoot = manifest?.['code_root'];
  const codeRoot = safeTarget(
    runDir,
    typeof declaredRoot === 'string' && declaredRoot.trim() !== ''
      ? declaredRoot
      : DEFAULT_CODE_ROOT,
    'code_root escapes run dir',
    errors,
  );
  for (const item of list(baseline['code_files'])) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      errors.push('baseline manifest code_files entry is not an object');
      continue;
    }
    const entry = item as Obj;
    const relative = entry['path'];
    const sourcePath = entry['source_path'];
    const label =
      typeof relative === 'string' && relative.trim() !== ''
        ? relative
        : typeof sourcePath === 'string' && sourcePath.trim() !== ''
          ? sourcePath
          : '<unknown>';
    let target: string | null = null;
    if (typeof sourcePath === 'string' && sourcePath.trim() !== '') {
      // source_path 与 files[] 一样是运行目录布局相对路径；baselineDir 只用于
      // 定位 manifest，实际哈希必须取被评估的 run 文件，否则封存副本会自证。
      target = safeTarget(
        runDir,
        sourcePath,
        'baseline code path escapes run dir',
        errors,
      );
    } else if (
      codeRoot !== null &&
      typeof relative === 'string' &&
      relative.trim() !== ''
    ) {
      // 旧格式无 source_path 时，path 相对运行目录的 code root。
      target = safeTarget(
        codeRoot,
        relative,
        'baseline code path escapes code root',
        errors,
      );
    }
    if (target === null) {
      if (
        !(typeof sourcePath === 'string' && sourcePath.trim() !== '') &&
        !(typeof relative === 'string' && relative.trim() !== '')
      ) {
        errors.push(`baseline code hash mismatch: ${label}`);
      }
      continue;
    }
    const expected = entry['sha256'];
    const actual = fileSha256(target);
    if (
      typeof expected !== 'string' ||
      expected.trim() === '' ||
      actual === null ||
      actual !== expected
    ) {
      errors.push(`baseline code hash mismatch: ${label}`);
    }
  }
}

function isMockExecution(execution: Obj | undefined): boolean {
  for (const run of list(execution?.['runs'])) {
    if (typeof run !== 'object' || run === null || Array.isArray(run)) {
      continue;
    }
    const row = run as Obj;
    const adapter = String(row['adapter'] ?? '');
    const metadata = asObj(row['metadata']);
    if (
      adapter.startsWith(MOCK_ADAPTER_PREFIX) ||
      metadata['mock'] === true
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 执行结果必须可追溯到封存代码与运行环境：
 * 每次运行的 `code_manifest_hash` 与 `env_fingerprint` 必须存在，并与
 * `automation-baseline-manifest.json` 记录的封存值一致；结果引用的
 * `code_artifact` 必须出现在 code manifest 中。
 */
function verifyExecutionTrace(
  runDir: string,
  artifacts: Record<string, Obj>,
  errors: string[],
  baselineDir: string,
): void {
  const execution = artifacts['execution_report_ir'];
  if (execution === undefined) return;

  const knownArtifacts = new Set<string>();
  for (const entry of list(artifacts['code_manifest']?.['artifacts'])) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      continue;
    }
    const path = (entry as Obj)['path'];
    if (typeof path === 'string' && path !== '') knownArtifacts.add(path);
  }

  const baseline = readJsonIfPresent(join(baselineDir, BASELINE_MANIFEST));
  const baselineHash =
    baseline !== null &&
    typeof baseline['code_manifest_hash'] === 'string' &&
    baseline['code_manifest_hash'].trim() !== ''
      ? baseline['code_manifest_hash']
      : null;
  const baselineHasFingerprint =
    baseline !== null && 'environment_fingerprint' in baseline;

  for (const item of list(execution['runs'])) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continue;
    }
    const run = item as Obj;
    const runId =
      typeof run['run_id'] === 'string' ? run['run_id'] : '<unknown>';
    const manifestHash = run['code_manifest_hash'];
    if (typeof manifestHash !== 'string' || manifestHash.trim() === '') {
      errors.push(`execution missing code_manifest_hash: ${runId}`);
    } else if (baselineHash !== null && manifestHash !== baselineHash) {
      errors.push(`execution code_manifest_hash mismatch: ${runId}`);
    }
    if (!('env_fingerprint' in run)) {
      errors.push(`execution missing env_fingerprint: ${runId}`);
    } else if (
      baselineHasFingerprint &&
      run['env_fingerprint'] !== baseline['environment_fingerprint']
    ) {
      errors.push(`execution env_fingerprint mismatch: ${runId}`);
    }
    for (const result of list(run['results'])) {
      if (typeof result !== 'object' || result === null || Array.isArray(result)) {
        continue;
      }
      const artifact = (result as Obj)['code_artifact'];
      if (
        typeof artifact === 'string' &&
        artifact !== '' &&
        knownArtifacts.size > 0 &&
        !knownArtifacts.has(artifact)
      ) {
        errors.push(`execution result references unknown code_artifact: ${artifact}`);
      }
    }
  }
}

/**
 * scope 语义：
 * - contract：允许 mock 与 `verified=0`，但必须显式 `assurance_open=true`，
 *   且不得把义务标记为已验证（不冒充正式保障）。
 * - assurance：不得使用 mock 证据，必须存在已验证证据且高风险义务已验证。
 */
function verifyAutomationScope(
  artifacts: Record<string, Obj>,
  runMetadata: Obj,
  errors: string[],
): void {
  const scope = runMetadata['assurance_scope'];
  if (scope !== 'contract' && scope !== 'assurance') {
    errors.push(
      `invalid assurance_scope: ${
        scope === undefined ? '<missing>' : String(scope)
      }`,
    );
    return;
  }

  const coverage = artifacts['automation_coverage_ir'];
  const execution = artifacts['execution_report_ir'];
  const assuranceOpen =
    coverage !== undefined && coverage['assurance_open'] === true;

  if (scope === 'contract') {
    if (!assuranceOpen) {
      errors.push('contract scope requires assurance_open=true');
    }
    for (const item of list(coverage?.['obligations'])) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        continue;
      }
      const obligation = item as Obj;
      if (obligation['verified'] === true) {
        errors.push(
          'contract scope must not mark obligations verified: ' +
            String(obligation['obligation_id'] ?? '<unknown>'),
        );
      }
    }
    const summary = asObj(coverage?.['summary']);
    if (typeof summary['verified'] === 'number' && summary['verified'] > 0) {
      errors.push('contract scope must not report verified>0');
    }
    return;
  }

  if (assuranceOpen) {
    errors.push('assurance scope must not record assurance_open=true');
  }
  if (isMockExecution(execution)) {
    errors.push('assurance scope requires real evidence (mock execution found)');
  }
  const summary = asObj(coverage?.['summary']);
  if (
    typeof summary['verified'] !== 'number' ||
    summary['verified'] <= 0
  ) {
    errors.push('assurance scope requires verified evidence');
  }
  for (const item of list(coverage?.['obligations'])) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continue;
    }
    const obligation = item as Obj;
    const risk = String(
      obligation['risk_level'] ?? obligation['risk'] ?? '',
    ).toUpperCase();
    if (risk !== 'HIGH' && risk !== 'CRITICAL') continue;
    if (obligation['verified'] !== true) {
      errors.push(
        'assurance scope high-risk obligation not verified: ' +
          String(obligation['obligation_id'] ?? '<unknown>'),
      );
    }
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

export interface EvaluateSampleOptions {
  /**
   * 封存基线目录。生产封存把 `automation-baseline-manifest.json` 写到独立
   * baselineDir，因此评估封存运行时必须显式传入；缺省时从 run 目录读取。
   */
  baselineDir?: string;
}

export function evaluateSample(
  sampleId: string,
  runDir: string,
  thresholds: Obj,
  kind = 'design',
  options: EvaluateSampleOptions = {},
): Obj {
  const artifacts = loadRunArtifacts(runDir);
  const errors = artifactErrors(artifacts);
  const warnings: string[] = [];
  const runMetadata = loadRunMetadata(runDir);
  const automation = kind === 'automation';
  const baselineDir =
    options.baselineDir === undefined
      ? runDir
      : resolve(options.baselineDir);
  let required: string[];
  let gatesToCheck: string[];
  if (automation) {
    required = [...AUTOMATION_REQUIRED_ARTIFACTS];
    gatesToCheck = AUTOMATION_GATES;
  } else if (kind === 'change') {
    required = [...CHANGE_REQUIRED_ARTIFACTS];
    gatesToCheck = CHANGE_GATES;
  } else {
    required = list(thresholds['required_artifacts']).map(String);
    gatesToCheck = DESIGN_GATES;
  }
  for (const artifactType of required) {
    if (artifactType in artifacts) continue;
    if (automation && AUTOMATION_OPTIONAL_ARTIFACTS.has(artifactType)) {
      warnings.push(`missing optional artifact: ${artifactType}`);
    } else {
      errors.push(`missing artifact: ${artifactType}`);
    }
  }
  // 自动化运行使用 automation-coverage-ir，不适用设计侧的覆盖义务台账规则。
  if (
    !automation &&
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
  if (automation) {
    // 自动化门禁消费已记录的封存结果，不重算（重算会掩盖封存漂移）。
    Object.assign(gates, automationGateResults(runDir, runMetadata, errors));
    verifyAutomationCodeHashes(runDir, artifacts, errors);
    verifyAutomationBaseline(runDir, artifacts, errors, baselineDir);
    verifyExecutionTrace(runDir, artifacts, errors, baselineDir);
    verifyAutomationScope(artifacts, runMetadata, errors);
  } else {
    for (const gate of gatesToCheck) {
      const result = check_gate(gate, gateArtifacts);
      gates[gate] = String(result['status']);
      if (result['status'] !== 'pass') {
        errors.push(
          `${gate}: ` + list(result['blockers']).map(String).join('; '),
        );
      }
    }
  }

  let metrics: Obj = {};
  if (!automation && kind !== 'change') {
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
    warnings,
  };
}

export function runEvaluation(
  corpusPath: string,
  runsRoot: string,
  thresholds: Obj,
  samples: string[] | null = null,
  requireAll = false,
  baselineDir: string | null = null,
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
      (kind !== 'design' && kind !== 'change' && kind !== 'automation') ||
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
    const detail = evaluateSample(
      id,
      runDir,
      thresholds,
      String(kind),
      baselineDir === null ? {} : { baselineDir },
    );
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
  let baselineDir: string | null = null;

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
          '[--baseline-dir BASELINE_DIR] ' +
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
    } else if (flag === '--baseline-dir') {
      const value = next();
      if (value === null) return 2;
      baselineDir = value;
      index += 1;
    } else if (flag.startsWith('--baseline-dir=')) {
      baselineDir = flag.slice('--baseline-dir='.length);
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
    baselineDir,
  );
  const text = pyJsonDumps(report, { indent: 2 });
  if (out) writeFileSync(out, text + '\n', 'utf8');
  console.log(text);
  return report['status'] === 'pass' ? 0 : 1;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
