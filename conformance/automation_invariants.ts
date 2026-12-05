/**
 * B5 自动化一致性不变量（只读）。
 *
 * 对一次自动化 run 目录做结构化检查：代码清单哈希、执行/评审绑定的哈希、
 * 发布目标文件、封存基线、高风险覆盖、计划关键字与 E-G1..E-G5 门禁文件。
 * 不写文件、不启动 Python；变异测试复制参考 run 后逐项破坏，断言对应不变量。
 */
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { canonicalJson, isDict, loadJson, sha256File, sha256Text } from '../tools/atd/common.js';
import { baselineContentHash } from '../tools/atd/automation_baseline.js';

export interface AutomationInvariantResult {
  name: string;
  status: 'pass' | 'fail';
  detail: string;
}

type Dict = Record<string, unknown>;

const ARTIFACTS = 'artifacts';
const GATES = ['E-G1', 'E-G2', 'E-G3', 'E-G4', 'E-G5'];
const HIGH_RISK = new Set(['HIGH', 'CRITICAL']);
const WAIVING_DISPOSITIONS = new Set(['not_applicable', 'waived']);
const UNIMPLEMENTED_KEYWORD_STATUSES = new Set(['missing', 'scaffolded', 'failed']);

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function artifactPath(runDir: string, name: string): string {
  return join(runDir, ARTIFACTS, name);
}

function readArtifact(runDir: string, name: string): Dict | null {
  const path = artifactPath(runDir, name);
  if (!isFile(path)) return null;
  try {
    return loadJson(path);
  } catch {
    return null;
  }
}

function dictArray(value: unknown): Dict[] {
  return Array.isArray(value) ? value.filter(isDict) : [];
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** 与 E-G4 一致：优先声明的 content_hash，缺失时回退到文件哈希。 */
function contentHashOf(runDir: string, name: string, data: Dict | null): string | null {
  const declared = nonEmpty(data?.['content_hash']);
  if (declared !== null) return declared;
  const path = artifactPath(runDir, name);
  return isFile(path) ? sha256File(path) : null;
}

function result(name: string, problems: string[], success: string): AutomationInvariantResult {
  if (problems.length === 0) {
    return { name, status: 'pass', detail: success };
  }
  return { name, status: 'fail', detail: problems.join('；') };
}

function codeRootOf(runDir: string, manifest: Dict): string {
  const configured = nonEmpty(manifest['code_root']) ?? join('workspace', 'code');
  return resolve(runDir, configured);
}

function codeManifestHashes(runDir: string): AutomationInvariantResult {
  const manifest = readArtifact(runDir, 'code-manifest.json');
  if (manifest === null) {
    return result('code-manifest-hashes', ['missing_code_manifest'], '');
  }
  const codeRoot = codeRootOf(runDir, manifest);
  const problems: string[] = [];
  const artifacts = dictArray(manifest['artifacts']);
  if (!Array.isArray(manifest['artifacts'])) {
    problems.push('code_manifest_artifacts_not_array');
  }
  for (const entry of artifacts) {
    const relative = nonEmpty(entry['path']);
    const expected = nonEmpty(entry['content_hash']);
    if (relative === null) {
      problems.push('code_artifact_path_missing');
      continue;
    }
    if (expected === null) {
      problems.push(`code_artifact_hash_missing: ${relative}`);
      continue;
    }
    const absolute = resolve(codeRoot, relative);
    if (!isFile(absolute)) {
      problems.push(`code_artifact_missing: ${relative}`);
      continue;
    }
    const actual = sha256File(absolute);
    if (actual !== expected) {
      problems.push(`code_artifact_hash_mismatch: ${relative}`);
    }
  }
  return result(
    'code-manifest-hashes',
    problems,
    `${artifacts.length} code artifact(s) match the manifest`,
  );
}

function executionManifestHash(runDir: string): AutomationInvariantResult {
  const manifest = readArtifact(runDir, 'code-manifest.json');
  const execution = readArtifact(runDir, 'execution-report-ir.json');
  if (manifest === null) {
    return result('execution-code-manifest-hash', ['missing_code_manifest'], '');
  }
  if (execution === null) {
    return result('execution-code-manifest-hash', ['missing_execution_report'], '');
  }
  const expected = nonEmpty(manifest['content_hash']);
  if (expected === null) {
    return result('execution-code-manifest-hash', ['code_manifest_content_hash_missing'], '');
  }
  const runs = dictArray(execution['runs']);
  if (runs.length === 0) {
    return result('execution-code-manifest-hash', ['no_execution_runs'], '');
  }
  const problems: string[] = [];
  for (const run of runs) {
    const declared = run['code_manifest_hash'];
    if (declared !== expected) {
      problems.push(
        `run_code_manifest_hash_mismatch: ${String(run['run_id'] ?? '<unknown>')}`,
      );
    }
  }
  return result(
    'execution-code-manifest-hash',
    problems,
    `${runs.length} run(s) bind to the code manifest`,
  );
}

function reviewInputHash(runDir: string): AutomationInvariantResult {
  const review = readArtifact(runDir, 'automation-review-report.json');
  if (review === null) {
    return result('review-input-manifest-hash', ['missing_automation_review_report'], '');
  }
  const planHash = contentHashOf(
    runDir,
    'automation-plan-ir.json',
    readArtifact(runDir, 'automation-plan-ir.json'),
  );
  const manifestHash = contentHashOf(
    runDir,
    'code-manifest.json',
    readArtifact(runDir, 'code-manifest.json'),
  );
  const executionHash = contentHashOf(
    runDir,
    'execution-report-ir.json',
    readArtifact(runDir, 'execution-report-ir.json'),
  );
  const missing: string[] = [];
  if (planHash === null) missing.push('automation-plan-ir.json');
  if (manifestHash === null) missing.push('code-manifest.json');
  if (executionHash === null) missing.push('execution-report-ir.json');
  if (missing.length > 0) {
    return result('review-input-manifest-hash', missing.map((name) => `missing_input: ${name}`), '');
  }
  const expected = sha256Text(
    canonicalJson({
      code_manifest_hash: manifestHash,
      execution_report_hash: executionHash,
      plan_hash: planHash,
    }),
  );
  const declared = nonEmpty(review['input_manifest_hash']);
  if (declared !== expected) {
    return result('review-input-manifest-hash', ['review_input_hash_mismatch'], '');
  }
  return result('review-input-manifest-hash', [], 'review input hash matches plan/code/execution');
}

function publishTargetHashes(runDir: string): AutomationInvariantResult {
  const record = readArtifact(runDir, 'publish-record-ir.json');
  if (record === null) {
    return result('publish-target-hashes', ['missing_publish_record'], '');
  }
  const targetRootValue = nonEmpty(record['target_root']);
  if (targetRootValue === null) {
    return result('publish-target-hashes', ['publish_target_root_missing'], '');
  }
  const targetRoot = resolve(runDir, targetRootValue);
  const files = dictArray(record['files']);
  if (!Array.isArray(record['files'])) {
    return result('publish-target-hashes', ['publish_files_not_array'], '');
  }
  const problems: string[] = [];
  for (const file of files) {
    const relative = nonEmpty(file['path']);
    if (relative === null) {
      problems.push('publish_file_path_missing');
      continue;
    }
    const status = file['status'];
    if (status === 'conflict' || status === 'would_copy') {
      problems.push(`publish_file_not_applied: ${relative}: ${String(status)}`);
    }
    const expected = nonEmpty(file['target_hash']);
    if (expected === null) {
      problems.push(`publish_target_hash_missing: ${relative}`);
      continue;
    }
    const absolute = resolve(targetRoot, relative);
    if (!isFile(absolute)) {
      problems.push(`publish_target_missing: ${relative}`);
      continue;
    }
    if (sha256File(absolute) !== expected) {
      problems.push(`publish_target_hash_mismatch: ${relative}`);
    }
  }
  return result(
    'publish-target-hashes',
    problems,
    `${files.length} published target file(s) match their hashes`,
  );
}

function baselineBinding(runDir: string): AutomationInvariantResult {
  const baseline = readArtifact(runDir, 'automation-baseline-ir.json');
  const manifest = readArtifact(runDir, 'code-manifest.json');
  const record = readArtifact(runDir, 'publish-record-ir.json');
  if (baseline === null) {
    return result('automation-baseline-binding', ['missing_automation_baseline'], '');
  }
  if (manifest === null || record === null) {
    return result(
      'automation-baseline-binding',
      ['missing_baseline_input'],
      '',
    );
  }
  const problems: string[] = [];
  if (baseline['sealed'] !== true) problems.push('automation_baseline_not_sealed');
  const manifestHash = nonEmpty(manifest['content_hash']);
  const recordHash = nonEmpty(record['content_hash']);
  if (manifestHash === null || baseline['code_manifest_hash'] !== manifestHash) {
    problems.push('automation_baseline_code_manifest_mismatch');
  }
  if (recordHash === null || baseline['publish_record_hash'] !== recordHash) {
    problems.push('automation_baseline_publish_record_mismatch');
  }
  if (nonEmpty(baseline['content_hash']) !== baselineContentHash(baseline)) {
    problems.push('automation_baseline_content_hash_mismatch');
  }
  return result(
    'automation-baseline-binding',
    problems,
    'sealed baseline binds the current code manifest and publish record',
  );
}

function highRiskCoverage(runDir: string): AutomationInvariantResult {
  const coverage = readArtifact(runDir, 'automation-coverage-ir.json');
  if (coverage === null) {
    return result('high-risk-coverage', ['missing_automation_coverage'], '');
  }
  const problems: string[] = [];
  let checked = 0;
  for (const obligation of dictArray(coverage['obligations'])) {
    const risk = String(obligation['risk_level'] ?? '').toUpperCase();
    if (!HIGH_RISK.has(risk)) continue;
    checked += 1;
    if (obligation['verified'] === true) continue;
    const disposition = String(obligation['disposition'] ?? '').trim().toLowerCase();
    if (WAIVING_DISPOSITIONS.has(disposition)) continue;
    problems.push(
      `high_risk_unverified: ${String(obligation['obligation_id'] ?? '<unknown>')}`,
    );
  }
  return result(
    'high-risk-coverage',
    problems,
    `${checked} HIGH/CRITICAL obligation(s) verified or waived`,
  );
}

function plannedKeywordsImplemented(runDir: string): AutomationInvariantResult {
  const plan = readArtifact(runDir, 'automation-plan-ir.json');
  if (plan === null) {
    return result('planned-keywords-implemented', ['missing_automation_plan'], '');
  }
  const keywordIds: string[] = [];
  const seen = new Set<string>();
  for (const item of dictArray(plan['items'])) {
    const list = Array.isArray(item['keyword_ids']) ? item['keyword_ids'] : [];
    for (const value of list) {
      if (typeof value !== 'string' || value === '' || seen.has(value)) continue;
      seen.add(value);
      keywordIds.push(value);
    }
  }
  if (keywordIds.length === 0) {
    return result('planned-keywords-implemented', [], 'no keywords referenced by the plan');
  }
  const keywordIr = readArtifact(runDir, 'keyword-ir.json');
  if (keywordIr === null) {
    return result('planned-keywords-implemented', ['missing_keyword_ir'], '');
  }
  const byId = new Map<string, Dict>();
  for (const entry of dictArray(keywordIr['keywords'])) {
    const id = nonEmpty(entry['keyword_id']);
    if (id !== null) byId.set(id, entry);
  }
  const problems: string[] = [];
  for (const id of keywordIds) {
    const entry = byId.get(id);
    if (entry === undefined) {
      problems.push(`planned_keyword_missing: ${id}`);
      continue;
    }
    const status = String(entry['status'] ?? '');
    if (UNIMPLEMENTED_KEYWORD_STATUSES.has(status)) {
      problems.push(`planned_keyword_not_implemented: ${id}: ${status}`);
    }
  }
  return result(
    'planned-keywords-implemented',
    problems,
    `${keywordIds.length} planned keyword(s) implemented`,
  );
}

function gatesPass(runDir: string): AutomationInvariantResult {
  const problems: string[] = [];
  for (const gate of GATES) {
    const path = join(runDir, 'gates', `${gate}.json`);
    if (!isFile(path)) {
      problems.push(`gate_missing: ${gate}`);
      continue;
    }
    try {
      const data = loadJson(path);
      if (data['status'] !== 'pass') {
        problems.push(`gate_not_pass: ${gate}: ${String(data['status'] ?? '<missing>')}`);
      }
    } catch {
      problems.push(`gate_invalid: ${gate}`);
    }
  }
  return result('gates-pass', problems, 'E-G1..E-G5 present and pass');
}

/**
 * 运行全部自动化一致性不变量。只读；返回逐项结果。
 */
export function runAutomationInvariants(runDir: string): AutomationInvariantResult[] {
  const resolved = resolve(runDir);
  return [
    codeManifestHashes(resolved),
    executionManifestHash(resolved),
    reviewInputHash(resolved),
    publishTargetHashes(resolved),
    baselineBinding(resolved),
    highRiskCoverage(resolved),
    plannedKeywordsImplemented(resolved),
    gatesPass(resolved),
  ];
}
