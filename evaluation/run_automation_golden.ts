#!/usr/bin/env node
/**
 * B5 自动化黄金参考运行器。
 *
 * 对 `evaluation/golden-dataset/reference/AUTO-001` 做确定性校验：
 * 1. 按 run manifest 校验每个产物的 schema 与文件哈希；
 * 2. 运行 E-G1..E-G5 门禁模块（`allowMock` 只用于黄金参考）；
 * 3. 对照 `automation-thresholds.json` 检查覆盖率和 flake；
 * 4. 输出 JSON 报告并以 0/1 退出。
 *
 * 默认不执行 Python，也不读取任何真实仓库或凭据；`--execute` 会在临时副本上
 * 调用 pytest，并把退出码与简要结果写入报告。
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ExecutionReport } from './automation_pytest_runner.js';

import { isDict, loadJson, sha256File } from '../tools/atd/common.js';
import { checkAutomationDesignGate } from '../tools/atd/automation_design.js';
import { checkAutomationCodeGate } from '../tools/atd/code_validate.js';
import { checkAutomationPublishGate } from '../tools/atd/automation_publish.js';
import { checkAutomationReviewGate } from '../tools/atd/automation_review.js';
import { checkExecutionGate } from '../tools/atd/execution_record.js';
import { schemaForArtifact, validateArtifact } from '../tools/atd/validate.js';

type Dict = Record<string, unknown>;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMAS_DIR = join(ROOT, 'schemas');
const DEFAULT_RUN_DIR = join(
  ROOT,
  'evaluation',
  'golden-dataset',
  'reference',
  'AUTO-001',
);
const DEFAULT_THRESHOLDS = join(ROOT, 'evaluation', 'automation-thresholds.json');
const GATES = ['E-G1', 'E-G2', 'E-G3', 'E-G4', 'E-G5'] as const;

interface Options {
  runDir: string;
  thresholdsPath: string;
  json: boolean;
  execute: boolean;
  pythonPath: string;
}

interface ArtifactEntry {
  path: string;
  artifact_type: string;
  sha256?: string;
}

interface GateSummary {
  status: 'pass' | 'fail';
  blockers: string[];
}

function parseArgs(argv: string[]): Options {
  let runDir = DEFAULT_RUN_DIR;
  let thresholdsPath = DEFAULT_THRESHOLDS;
  let json = false;
  let execute = false;
  let pythonPath = process.env.ATD_PYTEST_PYTHON ?? 'python3';
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--execute') {
      execute = true;
      continue;
    }
    if (arg === '--python' || arg.startsWith('--python=')) {
      const value = arg.includes('=')
        ? arg.slice('--python='.length)
        : argv[++index];
      if (value === undefined) throw new Error('--python 需要一个路径');
      pythonPath = value;
      continue;
    }
    if (arg === '--run-dir' || arg.startsWith('--run-dir=')) {
      const value = arg.includes('=')
        ? arg.slice('--run-dir='.length)
        : argv[++index];
      if (value === undefined) throw new Error('--run-dir 需要一个路径');
      runDir = resolve(value);
      continue;
    }
    if (arg === '--thresholds' || arg.startsWith('--thresholds=')) {
      const value = arg.includes('=')
        ? arg.slice('--thresholds='.length)
        : argv[++index];
      if (value === undefined) throw new Error('--thresholds 需要一个路径');
      thresholdsPath = resolve(value);
      continue;
    }
    throw new Error(`未知参数：${arg}`);
  }
  return { runDir, thresholdsPath, json, execute, pythonPath };
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function dictArray(value: unknown): Dict[] {
  return Array.isArray(value) ? value.filter(isDict) : [];
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function readJson(path: string): Dict | null {
  if (!isFile(path)) return null;
  try {
    return loadJson(path);
  } catch {
    return null;
  }
}

/** 从 run manifest 读取产物清单；缺失时回退到扫描 artifacts/。 */
function artifactEntries(runDir: string, errors: string[]): ArtifactEntry[] {
  const manifest = readJson(join(runDir, 'manifest.json'));
  const entries: ArtifactEntry[] = [];
  if (manifest !== null && Array.isArray(manifest['artifacts'])) {
    for (const raw of manifest['artifacts']) {
      if (!isDict(raw)) {
        errors.push('manifest_artifact_invalid');
        continue;
      }
      const path = nonEmpty(raw['path']);
      const artifactType = nonEmpty(raw['artifact_type']);
      if (path === null || artifactType === null) {
        errors.push('manifest_artifact_missing_fields');
        continue;
      }
      const hash = nonEmpty(raw['sha256']) ?? nonEmpty(raw['hash']) ?? undefined;
      entries.push({ path, artifact_type: artifactType, sha256: hash });
    }
    return entries.sort((left, right) => (left.path < right.path ? -1 : 1));
  }

  errors.push('manifest_json_missing_artifacts');
  const artifactsDir = join(runDir, 'artifacts');
  let names: string[] = [];
  try {
    names = readdirSync(artifactsDir)
      .filter((name) => name.endsWith('.json'))
      .sort();
  } catch {
    return entries;
  }
  for (const name of names) {
    const data = readJson(join(artifactsDir, name));
    const artifactType = nonEmpty(data?.['artifact_type']);
    if (artifactType === null) continue;
    entries.push({
      path: `artifacts/${name}`,
      artifact_type: artifactType,
      sha256: sha256File(join(artifactsDir, name)),
    });
  }
  return entries;
}

function validateArtifacts(
  runDir: string,
  entries: ArtifactEntry[],
): { artifacts: Dict[]; errors: string[] } {
  const errors: string[] = [];
  const artifacts: Dict[] = [];
  if (entries.length === 0) errors.push('no_artifacts');

  for (const entry of entries) {
    const absolute = resolve(runDir, entry.path);
    const itemErrors: string[] = [];
    if (!isFile(absolute)) {
      itemErrors.push('missing_file');
    } else {
      if (entry.sha256 !== undefined) {
        const actual = sha256File(absolute);
        if (actual !== entry.sha256) {
          itemErrors.push('manifest_hash_mismatch');
        }
      }
      const data = readJson(absolute);
      if (data === null) {
        itemErrors.push('invalid_json');
      } else {
        try {
          const schemaPath = schemaForArtifact(entry.artifact_type, SCHEMAS_DIR);
          itemErrors.push(...validateArtifact(data, schemaPath, SCHEMAS_DIR));
        } catch (error) {
          itemErrors.push(
            `schema_error: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    const status = itemErrors.length === 0 ? 'pass' : 'fail';
    if (status === 'fail') {
      errors.push(`${entry.path}: ${itemErrors.join(', ')}`);
    }
    artifacts.push({
      path: entry.path,
      artifact_type: entry.artifact_type,
      status,
      errors: itemErrors,
    });
  }
  return { artifacts, errors };
}

function runGates(runDir: string): Record<string, GateSummary> {
  const results = [
    checkAutomationDesignGate(runDir),
    checkAutomationCodeGate(runDir),
    checkExecutionGate(runDir, { allowMock: true }),
    checkAutomationReviewGate(runDir),
    checkAutomationPublishGate(runDir),
  ];
  const summary: Record<string, GateSummary> = {};
  for (const gate of results) {
    summary[gate.gate] = {
      status: gate.status,
      blockers: [...gate.blockers],
    };
  }
  return summary;
}

function checkGateFiles(
  runDir: string,
  gates: Record<string, GateSummary>,
  expected: Dict | null,
  errors: string[],
): void {
  for (const gate of GATES) {
    const path = join(runDir, 'gates', `${gate}.json`);
    if (!isFile(path)) {
      errors.push(`gate_file_missing: ${gate}`);
      continue;
    }
    const data = readJson(path);
    if (data === null) {
      errors.push(`gate_file_invalid: ${gate}`);
      continue;
    }
    if (data['status'] !== 'pass') {
      errors.push(`gate_file_not_pass: ${gate}: ${String(data['status'] ?? '<missing>')}`);
    }
    if (expected !== null && expected[gate] !== undefined && expected[gate] !== data['status']) {
      errors.push(`gate_file_status_mismatch: ${gate}`);
    }
    const computed = gates[gate];
    if (computed !== undefined && computed.status !== data['status']) {
      errors.push(`gate_computed_status_mismatch: ${gate}`);
    }
    if (computed !== undefined && computed.status !== 'pass') {
      for (const blocker of computed.blockers) {
        errors.push(`${gate}: ${blocker}`);
      }
    }
  }
}

function thresholdKey(runDir: string): string {
  return basename(runDir);
}

function checkThresholds(
  runDir: string,
  thresholdsPath: string,
  coverage: Dict | null,
  flaky: Dict | null,
  errors: string[],
): void {
  const thresholds = readJson(thresholdsPath);
  if (thresholds === null) {
    errors.push(`thresholds_missing: ${thresholdsPath}`);
    return;
  }
  let key = thresholdKey(runDir);
  let config: Dict | null = isDict(thresholds[key]) ? (thresholds[key] as Dict) : null;
  if (config === null) {
    const run = readJson(join(runDir, 'run.json'));
    const runId = nonEmpty(run?.['run_id']);
    if (runId !== null && isDict(thresholds[runId])) {
      key = runId;
      config = thresholds[runId] as Dict;
    }
  }
  if (config === null) {
    const keys = Object.keys(thresholds).filter((name) => isDict(thresholds[name]));
    if (keys.length === 1) {
      key = keys[0];
      config = thresholds[key] as Dict;
    }
  }
  if (config === null) {
    errors.push(`thresholds_entry_missing: ${key}`);
    return;
  }

  const summary = isDict(coverage?.['summary']) ? (coverage?.['summary'] as Dict) : null;
  if (summary === null) {
    errors.push('coverage_summary_missing');
  } else {
    for (const metric of ['designed', 'automated', 'verified'] as const) {
      const required = config[metric];
      const actual = summary[metric];
      if (typeof required !== 'number' || typeof actual !== 'number') {
        errors.push(`coverage_metric_invalid: ${metric}`);
      } else if (actual < required) {
        errors.push(`coverage_below_threshold: ${metric}: ${actual} < ${required}`);
      }
    }
  }

  const flakeSummary = isDict(flaky?.['summary']) ? (flaky?.['summary'] as Dict) : null;
  if (flakeSummary === null) {
    errors.push('flake_summary_missing');
  } else {
    const maxFlaky = config['max_flaky'];
    const actualFlaky = flakeSummary['flaky'];
    if (typeof maxFlaky !== 'number' || typeof actualFlaky !== 'number') {
      errors.push('flake_threshold_invalid');
    } else if (actualFlaky > maxFlaky) {
      errors.push(`flaky_above_threshold: ${actualFlaky} > ${maxFlaky}`);
    }
  }
}

async function main(): Promise<number> {
  let options: Options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  const runDir = options.runDir;
  const errors: string[] = [];
  if (!existsSync(runDir)) {
    process.stdout.write(
      JSON.stringify(
        {
          run_dir: runDir,
          artifacts: [],
          gates: {},
          coverage: null,
          flaky: null,
          status: 'fail',
          errors: ['run_dir_missing'],
        },
        null,
        2,
      ) + '\n',
    );
    return 1;
  }

  const entries = artifactEntries(runDir, errors);
  const validated = validateArtifacts(runDir, entries);
  errors.push(...validated.errors);

  const gates = runGates(runDir);
  const manifest = readJson(join(runDir, 'manifest.json'));
  const expectedGates =
    manifest !== null && isDict(manifest['gates']) ? (manifest['gates'] as Dict) : null;
  checkGateFiles(runDir, gates, expectedGates, errors);

  const coverage = readJson(join(runDir, 'artifacts', 'automation-coverage-ir.json'));
  const flaky = readJson(join(runDir, 'artifacts', 'flake-report-ir.json'));
  checkThresholds(runDir, options.thresholdsPath, coverage, flaky, errors);

  const gatePass = GATES.every((gate) => gates[gate]?.status === 'pass');
  const artifactPass = validated.artifacts.every((item) => item['status'] === 'pass');

  let execution: ExecutionReport | null = null;
  if (options.execute) {
    const { executePytest } = await import('./automation_pytest_runner.js');
    execution = executePytest(runDir, options.pythonPath, errors);
  }

  const status =
    errors.length === 0 && gatePass && artifactPass ? 'pass' : 'fail';

  const coverageSummary = isDict(coverage?.['summary']) ? (coverage?.['summary'] as Dict) : null;
  const flakeSummary = isDict(flaky?.['summary']) ? (flaky?.['summary'] as Dict) : null;
  const report = {
    run_dir: runDir,
    artifacts: validated.artifacts,
    gates,
    coverage:
      coverageSummary === null
        ? null
        : {
            total: coverageSummary['total'] ?? null,
            designed: coverageSummary['designed'] ?? null,
            automated: coverageSummary['automated'] ?? null,
            verified: coverageSummary['verified'] ?? null,
          },
    flaky:
      flakeSummary === null
        ? null
        : {
            total: flakeSummary['total'] ?? null,
            flaky: flakeSummary['flaky'] ?? null,
            high_risk_flaky: flakeSummary['high_risk_flaky'] ?? null,
            quarantined: flakeSummary['quarantined'] ?? null,
          },
    status,
    errors,
    ...(execution === null ? {} : { execution }),
  };
  if (execution !== null) {
    process.stderr.write(
      `pytest exit code: ${String(execution.exit_code)}` +
        (execution.summary === null
          ? '\n'
          : ` (${String(execution.summary.tests)} tests, ` +
            `${String(execution.summary.failures)} failures, ` +
            `${String(execution.summary.errors)} errors, ` +
            `${String(execution.summary.skipped)} skipped)\n`),
    );
  }
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  return status === 'pass' ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
