#!/usr/bin/env node
/** 对照 M0 一致性不变量检查运行目录。 */
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { automationReviewInputHash } from '../tools/atd/automation_review.js';
import { loadJson, sha256File } from '../tools/atd/common.js';
import { check_gate } from '../tools/atd/gate.js';
import { isWithin, safeJoinWithin } from '../tools/atd/security.js';
import { build_traceability } from '../tools/atd/traceability.js';
import { schemaForArtifact, validateArtifact } from '../tools/atd/validate.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMAS_DIR = join(ROOT, 'schemas');
const INVARIANTS = join(ROOT, 'conformance', 'expected', 'invariants.json');

type Obj = Record<string, unknown>;

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asObj(value: unknown): Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Obj)
    : {};
}

function isFile(path: string): boolean {
  try {
    return existsSync(path);
  } catch {
    return false;
  }
}

function loadArtifacts(runDir: string): Record<string, Obj> {
  const artifacts: Record<string, Obj> = {};
  let names: string[];
  try {
    names = readdirSync(join(runDir, 'artifacts')).sort();
  } catch {
    return artifacts;
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    let data: Obj;
    try {
      data = loadJson(join(runDir, 'artifacts', name));
    } catch {
      continue;
    }
    const artifactType = data['artifact_type'];
    if (artifactType && artifactType !== 'traceability') {
      const key = String(artifactType);
      if (!(key in artifacts)) artifacts[key] = data;
    }
  }
  return artifacts;
}

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 自动化运行：含自动化计划或执行报告，走独立的 conformance 不变量。 */
function isAutomationRun(artifacts: Record<string, Obj>): boolean {
  return (
    isObj(artifacts['automation_plan_ir']) ||
    isObj(artifacts['execution_report_ir'])
  );
}

function readJsonIfPresent(path: string): Obj | null {
  if (!isFile(path)) return null;
  try {
    return loadJson(path);
  } catch {
    return null;
  }
}

function fileSha256(path: string): string | null {
  try {
    return sha256File(path);
  } catch {
    return null;
  }
}

/** 安全拼接：越界路径记录问题并返回 null。 */
function safeTarget(
  root: string,
  relative: string,
  label: string,
  problems: string[],
): string | null {
  try {
    return safeJoinWithin(root, relative);
  } catch {
    problems.push(`${label}: ${relative}`);
    return null;
  }
}

/** 门禁状态优先取 `gates/<gate>.json`，回退 run.json 的 `gates`。 */
function recordedGateStatus(
  runDir: string,
  runMetadata: Obj,
  gate: string,
): string | null {
  const fromFile = readJsonIfPresent(join(runDir, 'gates', `${gate}.json`));
  if (fromFile !== null && typeof fromFile['status'] === 'string') {
    return fromFile['status'];
  }
  const recorded = asObj(runMetadata['gates']);
  return typeof recorded[gate] === 'string' ? String(recorded[gate]) : null;
}

function isMockRun(run: Obj): boolean {
  const adapter = String(run['adapter'] ?? '');
  const metadata = asObj(run['metadata']);
  return adapter.startsWith('mock') || metadata['mock'] === true;
}

/** HIGH/CRITICAL 义务的人工证据：豁免或显式手工验证。 */
function hasManualEvidence(obligation: Obj): boolean {
  for (const key of [
    'waiver',
    'waiver_id',
    'manual_evidence',
    'manual_evidence_ref',
  ]) {
    const value = obligation[key];
    if (typeof value === 'string' && value.trim() !== '') return true;
    if (isObj(value) && Object.keys(value).length > 0) return true;
    if (Array.isArray(value) && value.length > 0) return true;
  }
  return String(obligation['verified_by'] ?? '').toLowerCase() === 'manual';
}

export interface ConformanceOptions {
  /**
   * 封存基线目录。生产封存把 `automation-baseline-manifest.json` 写到独立
   * baselineDir；缺省时从 run 目录读取（历史参考运行）。
   */
  baselineDir?: string;
}

/**
 * 自动化一致性不变量。仅在 artifacts 含自动化产物时执行；设计/变更运行
 * 不受影响（也不把自动化产物加入全局 required_artifacts）。
 */
export function checkAutomationInvariants(
  artifacts: Record<string, Obj>,
  runMetadata: Obj,
  runDir: string,
  baselineDir?: string,
): string[] {
  if (!isAutomationRun(artifacts)) return [];
  const problems: string[] = [];
  const baselineRoot =
    baselineDir === undefined ? runDir : resolve(baselineDir);

  /* 1. code-manifest 文件哈希与磁盘一致 ---------------------------- */
  const manifest = artifacts['code_manifest'];
  const declaredRoot = isObj(manifest) ? manifest['code_root'] : undefined;
  const rootRelative =
    typeof declaredRoot === 'string' && declaredRoot.trim() !== ''
      ? declaredRoot
      : join('workspace', 'code');
  const codeRoot = safeTarget(
    runDir,
    rootRelative,
    'automation: code_root escapes run dir',
    problems,
  );
  const knownArtifacts = new Set<string>();
  if (isObj(manifest) && codeRoot !== null) {
    for (const item of list(manifest['artifacts'])) {
      if (!isObj(item)) {
        problems.push('automation: code-manifest entry is not an object');
        continue;
      }
      const relative = item['path'];
      if (typeof relative !== 'string' || relative.trim() === '') {
        problems.push('automation: code-manifest entry missing path');
        continue;
      }
      const target = safeTarget(
        codeRoot,
        relative,
        'automation: code-manifest path escapes code root',
        problems,
      );
      if (target === null) continue;
      knownArtifacts.add(relative);
      const expected = item['content_hash'];
      const actual = fileSha256(target);
      if (
        typeof expected !== 'string' ||
        expected.trim() === '' ||
        actual === null ||
        actual !== expected
      ) {
        problems.push(`automation: code hash mismatch: ${relative}`);
      }
    }
  }

  const baseline = readJsonIfPresent(
    join(baselineRoot, 'automation-baseline-manifest.json'),
  );

  /* 2. 每条执行结果可追溯到 code_manifest_hash / env_fingerprint -- */
  const execution = artifacts['execution_report_ir'];
  if (isObj(execution)) {
    const baselineHash =
      isObj(baseline) &&
      typeof baseline['code_manifest_hash'] === 'string' &&
      baseline['code_manifest_hash'].trim() !== ''
        ? baseline['code_manifest_hash']
        : null;
    for (const item of list(execution['runs'])) {
      if (!isObj(item)) continue;
      const runId =
        typeof item['run_id'] === 'string' ? item['run_id'] : '<unknown>';
      const manifestHash = item['code_manifest_hash'];
      if (typeof manifestHash !== 'string' || manifestHash.trim() === '') {
        problems.push(
          `automation: execution missing code_manifest_hash: ${runId}`,
        );
      } else if (baselineHash !== null && manifestHash !== baselineHash) {
        problems.push(
          `automation: execution code_manifest_hash mismatch: ${runId}`,
        );
      }
      if (!('env_fingerprint' in item)) {
        problems.push(`automation: execution missing env_fingerprint: ${runId}`);
      }
      for (const result of list(item['results'])) {
        if (!isObj(result)) continue;
        const artifactPath = result['code_artifact'];
        if (
          typeof artifactPath === 'string' &&
          artifactPath !== '' &&
          knownArtifacts.size > 0 &&
          !knownArtifacts.has(artifactPath)
        ) {
          problems.push(
            'automation: execution result references unknown ' +
              `code_artifact: ${artifactPath}`,
          );
        }
      }
    }
  }

  /* 3. scope 语义 -------------------------------------------------- */
  const scope = runMetadata['assurance_scope'];
  const coverage = artifacts['automation_coverage_ir'];
  if (scope === 'assurance') {
    if (isObj(execution)) {
      for (const item of list(execution['runs'])) {
        if (!isObj(item) || !isMockRun(item)) continue;
        const runId =
          typeof item['run_id'] === 'string' ? item['run_id'] : '<unknown>';
        problems.push(
          `automation: assurance scope rejects mock evidence: ${runId}`,
        );
      }
    }
  } else if (scope === 'contract') {
    if (!(isObj(coverage) && coverage['assurance_open'] === true)) {
      problems.push('automation: contract scope requires assurance_open=true');
    }
    if (isObj(coverage)) {
      for (const item of list(coverage['obligations'])) {
        if (!isObj(item) || item['verified'] !== true) continue;
        problems.push(
          'automation: contract scope requires verified=false: ' +
            String(item['obligation_id'] ?? '<unknown>'),
        );
      }
      const summary = asObj(coverage['summary']);
      if (
        typeof summary['verified'] === 'number' &&
        summary['verified'] > 0
      ) {
        problems.push(
          'automation: contract scope requires verified=false for summary',
        );
      }
    }
  } else {
    problems.push(
      `automation: invalid assurance_scope: ${
        scope === undefined ? '<missing>' : String(scope)
      }`,
    );
  }

  /* 4. E-G5 必须 pass；基线 manifest 独立要求且锚定哈希 ----------- */
  const eg5 = recordedGateStatus(runDir, runMetadata, 'E-G5');
  if (eg5 !== 'pass') {
    // 删除或回退 E-G5 不能绕过评审/封存锚定。
    problems.push(`automation: E-G5 not pass: ${eg5 ?? 'missing'}`);
  } else {
    const review = readJsonIfPresent(
      join(runDir, 'artifacts', 'automation-review-report.json'),
    );
    if (!isObj(review)) {
      problems.push('automation: missing automation-review-report.json');
    } else {
      const expected = automationReviewInputHash(runDir);
      if (expected.hash === null) {
        problems.push(
          'automation: missing review input artifact: ' +
            expected.missing.join(', '),
        );
      } else if (review['input_manifest_hash'] !== expected.hash) {
        problems.push('automation: review input_manifest_hash mismatch');
      }
    }
  }

  // 基线 manifest 与 E-G5 独立要求：缺门禁文件不能绕过封存锚定。
  if (!isObj(baseline)) {
    problems.push('automation: missing automation-baseline-manifest.json');
  } else {
    const baselineFiles = list(baseline['files']);
    if (baselineFiles.length === 0) {
      problems.push('automation: baseline manifest files[] is empty');
    }
    for (const item of baselineFiles) {
      if (!isObj(item)) {
        problems.push(
          'automation: baseline manifest file entry is not an object',
        );
        continue;
      }
      const relative = item['path'];
      if (typeof relative !== 'string' || relative.trim() === '') {
        problems.push(
          'automation: baseline manifest file entry missing path',
        );
        continue;
      }
      const target = safeTarget(
        runDir,
        relative,
        'automation: baseline file path escapes run dir',
        problems,
      );
      if (target === null) continue;
      const expected = item['sha256'];
      const actual = fileSha256(target);
      if (
        typeof expected !== 'string' ||
        expected.trim() === '' ||
        actual === null ||
        actual !== expected
      ) {
        problems.push(
          `automation: baseline file hash mismatch: ${relative}`,
        );
      }
    }

    // code_files[] 独立交叉校验：即使 files[] 被清空或伪造也不能放过代码漂移。
    for (const item of list(baseline['code_files'])) {
      if (!isObj(item)) {
        problems.push(
          'automation: baseline manifest code_files entry is not an object',
        );
        continue;
      }
      const relative = item['path'];
      const sourcePath = item['source_path'];
      const label =
        typeof relative === 'string' && relative.trim() !== ''
          ? relative
          : typeof sourcePath === 'string' && sourcePath.trim() !== ''
            ? sourcePath
            : '<unknown>';
      let target: string | null = null;
      if (typeof sourcePath === 'string' && sourcePath.trim() !== '') {
        // source_path 是运行目录布局相对路径；baselineRoot 只用于定位
        // manifest，哈希必须取被评估的 run 文件，否则封存副本会自证。
        target = safeTarget(
          runDir,
          sourcePath,
          'automation: baseline code path escapes run dir',
          problems,
        );
      } else if (
        codeRoot !== null &&
        typeof relative === 'string' &&
        relative.trim() !== ''
      ) {
        target = safeTarget(
          codeRoot,
          relative,
          'automation: baseline code path escapes code root',
          problems,
        );
      }
      if (target === null) {
        if (
          !(typeof sourcePath === 'string' && sourcePath.trim() !== '') &&
          !(typeof relative === 'string' && relative.trim() !== '')
        ) {
          problems.push(`automation: baseline code hash mismatch: ${label}`);
        }
        continue;
      }
      const expected = item['sha256'];
      const actual = fileSha256(target);
      if (
        typeof expected !== 'string' ||
        expected.trim() === '' ||
        actual === null ||
        actual !== expected
      ) {
        problems.push(`automation: baseline code hash mismatch: ${label}`);
      }
    }
  }

  /* 5. HIGH/CRITICAL verified=false 的 assurance 证据 -------------- */
  if (scope === 'assurance' && isObj(coverage)) {
    for (const item of list(coverage['obligations'])) {
      if (!isObj(item)) continue;
      const risk = String(
        item['risk_level'] ?? item['risk'] ?? '',
      ).toUpperCase();
      if (risk !== 'HIGH' && risk !== 'CRITICAL') continue;
      if (item['verified'] === true) continue;
      if (hasManualEvidence(item)) continue;
      problems.push(
        `automation: assurance scope ${risk} obligation lacks ` +
          `waiver/manual evidence: ${
            String(item['obligation_id'] ?? '<unknown>')
          }`,
      );
    }
  }

  /* 6. 计划关键字均已实现（main invariant 迁移，只读） ------------ */
  const plan = artifacts['automation_plan_ir'];
  if (isObj(plan)) {
    const keywordIds: string[] = [];
    const seen = new Set<string>();
    for (const item of list(plan['items'])) {
      if (!isObj(item)) continue;
      for (const value of list(item['keyword_ids'])) {
        if (typeof value !== 'string' || value === '' || seen.has(value)) {
          continue;
        }
        seen.add(value);
        keywordIds.push(value);
      }
    }
    if (keywordIds.length > 0) {
      const keywordIr = artifacts['keyword_ir'];
      if (!isObj(keywordIr)) {
        problems.push('automation: missing keyword-ir for planned keywords');
      } else {
        const byId = new Map<string, Obj>();
        for (const entry of list(keywordIr['keywords'])) {
          if (!isObj(entry)) continue;
          const id = entry['keyword_id'];
          if (typeof id === 'string' && id !== '') byId.set(id, entry);
        }
        const unimplemented = new Set(['missing', 'scaffolded', 'failed']);
        for (const id of keywordIds) {
          const entry = byId.get(id);
          if (entry === undefined) {
            problems.push(`automation: planned keyword missing: ${id}`);
            continue;
          }
          const status = String(entry['status'] ?? '');
          if (unimplemented.has(status)) {
            problems.push(
              `automation: planned keyword not implemented: ${id}: ${status}`,
            );
          }
        }
      }
    }
  }

  /* 7. 发布记录存在时校验目标文件哈希（main invariant 迁移，只读） - */
  const publishRecord = artifacts['publish_record'];
  if (isObj(publishRecord) && publishRecord['dry_run'] !== true) {
    const targetRootValue = publishRecord['target_root'];
    const targetRoot =
      typeof targetRootValue === 'string' && targetRootValue.trim() !== ''
        ? resolve(targetRootValue)
        : null;
    if (targetRoot === null) {
      problems.push('automation: publish record missing target_root');
    } else {
      for (const item of list(publishRecord['files'])) {
        if (!isObj(item)) {
          problems.push(
            'automation: publish record file entry is not an object',
          );
          continue;
        }
        const targetValue = item['target'];
        const label =
          typeof targetValue === 'string' && targetValue.trim() !== ''
            ? targetValue
            : '<unknown>';
        if (item['action'] === 'failed') {
          problems.push(`automation: publish action failed: ${label}`);
          continue;
        }
        if (
          typeof targetValue !== 'string' ||
          targetValue.trim() === '' ||
          !isWithin(targetRoot, resolve(targetValue))
        ) {
          problems.push(`automation: publish target escapes target_root: ${label}`);
          continue;
        }
        const expected = item['target_hash'];
        if (typeof expected !== 'string' || expected.trim() === '') {
          problems.push(`automation: publish target hash missing: ${label}`);
          continue;
        }
        const actual = fileSha256(resolve(targetValue));
        if (actual === null) {
          problems.push(`automation: publish target missing: ${label}`);
        } else if (actual !== expected) {
          problems.push(`automation: publish target hash mismatch: ${label}`);
        }
      }
    }
  }

  return problems;
}

const OBLIGATION_STATUSES = [
  'uncovered',
  'point_covered',
  'covered',
  'not_applicable_proposed',
  'not_applicable',
  'pending',
  'waived',
  'stale',
] as const;
const HIGH_RISK = new Set(['CRITICAL', 'HIGH']);

function obligations(ledger: Obj): Obj[] {
  const rows = ledger['obligations'];
  return list(rows)
    .filter((row): row is Obj => asObj(row) === row && row !== null)
    .map(asObj);
}

function obligationId(obligation: Obj): string {
  return String(obligation['obligation_id'] || '<unknown>');
}

function statusCounts(rows: Obj[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const status of OBLIGATION_STATUSES) counts[status] = 0;
  counts['total'] = rows.length;
  for (const row of rows) {
    const status = row['status'];
    if (typeof status === 'string' && status in counts) {
      counts[status] += 1;
    }
  }
  return counts;
}

function expectedBucket(rows: Obj[]): Record<string, number> {
  const counts = statusCounts(rows);
  counts['applicable'] =
    counts['total'] - counts['not_applicable'] - counts['waived'];
  return counts;
}

function compareBucket(
  label: string,
  declared: unknown,
  expected: Record<string, number>,
  problems: string[],
): void {
  if (typeof declared !== 'object' || declared === null || Array.isArray(declared)) {
    problems.push(`coverage: missing summary.${label}`);
    return;
  }
  const record = declared as Obj;
  for (const field of ['total', ...OBLIGATION_STATUSES, 'applicable']) {
    if (!(field in record)) {
      problems.push(`coverage: summary.${label}.${field} missing`);
    } else if (record[field] !== expected[field]) {
      problems.push(
        `coverage: summary.${label}.${field}=${String(record[field])} ` +
          `!= detail=${expected[field]}`,
      );
    }
  }
}

function checkSummaryCounts(ledger: Obj, rows: Obj[]): string[] {
  const summary = ledger['summary'];
  if (typeof summary !== 'object' || summary === null || Array.isArray(summary)) {
    return ['coverage: missing summary'];
  }
  const summaryRecord = summary as Obj;
  const problems: string[] = [];

  const expected = statusCounts(rows);
  for (const key of ['total', ...OBLIGATION_STATUSES]) {
    if (!(key in summaryRecord)) {
      problems.push(`coverage: summary.${key} missing`);
    } else if (summaryRecord[key] !== expected[key]) {
      problems.push(
        `coverage: summary.${key}=${String(summaryRecord[key])} ` +
          `!= detail=${expected[key]}`,
      );
    }
  }

  const byDisposition = summaryRecord['by_disposition'];
  if (
    typeof byDisposition !== 'object' ||
    byDisposition === null ||
    Array.isArray(byDisposition)
  ) {
    problems.push('coverage: missing summary.by_disposition');
  } else {
    const disposition = byDisposition as Obj;
    for (const status of OBLIGATION_STATUSES) {
      if (!(status in disposition)) {
        problems.push(
          `coverage: summary.by_disposition.${status} missing`,
        );
      } else if (disposition[status] !== expected[status]) {
        problems.push(
          `coverage: summary.by_disposition.${status}=` +
            `${String(disposition[status])} != detail=${expected[status]}`,
        );
      }
    }
    for (const key of Object.keys(disposition)) {
      if (
        !(OBLIGATION_STATUSES as readonly string[]).includes(key) &&
        disposition[key] !== 0
      ) {
        problems.push(
          `coverage: unexpected summary.by_disposition.${key}`,
        );
      }
    }
  }

  const checkBreakdown = (name: string, field: string): void => {
    const breakdown = summaryRecord[name];
    if (
      typeof breakdown !== 'object' ||
      breakdown === null ||
      Array.isArray(breakdown)
    ) {
      problems.push(`coverage: missing summary.${name}`);
      return;
    }
    const record = breakdown as Obj;
    const grouped = new Map<string, Obj[]>();
    for (const row of rows) {
      const key = String(row[field] || '');
      const bucket = grouped.get(key);
      if (bucket) bucket.push(row);
      else grouped.set(key, [row]);
    }
    for (const [key, bucket] of grouped) {
      if (!(key in record)) {
        problems.push(`coverage: missing summary.${name}.${key}`);
        continue;
      }
      compareBucket(
        `${name}.${key}`,
        record[key],
        expectedBucket(bucket),
        problems,
      );
    }
    for (const key of Object.keys(record)) {
      if (!grouped.has(key)) {
        problems.push(`coverage: unexpected summary.${name}.${key}`);
      }
    }
  };

  checkBreakdown('by_family', 'family');
  checkBreakdown('by_risk_tier', 'risk_level');
  return problems;
}

function coverageProfile(artifacts: Record<string, Obj>): string | null {
  const value = artifacts['coverage_profile'];
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Obj;
    const profile = record['coverage_profile'] || record['profile'];
    if (typeof profile === 'string') return profile;
  }
  for (const key of ['run', 'run_manifest', 'run_json', 'run_metadata']) {
    const row = artifacts[key];
    if (
      typeof row === 'object' &&
      row !== null &&
      !Array.isArray(row) &&
      typeof (row as Obj)['coverage_profile'] === 'string'
    ) {
      return String((row as Obj)['coverage_profile']);
    }
  }
  return null;
}

export function checkCoverageInvariants(
  artifacts: Record<string, Obj>,
  invariants: Obj,
): string[] {
  const config = invariants['coverage'];
  if (
    typeof config !== 'object' ||
    config === null ||
    Array.isArray(config)
  ) {
    return [];
  }
  const configRecord = config as Obj;
  if (coverageProfile(artifacts) === 'legacy') return [];
  const ledger = artifacts['coverage_obligation_ir'];
  if (
    typeof ledger !== 'object' ||
    ledger === null ||
    Array.isArray(ledger)
  ) {
    return [];
  }
  const ledgerRecord = ledger as Obj;

  const rows = obligations(ledgerRecord);
  const problems: string[] = [];

  if (configRecord['require_no_high_risk_uncovered_or_stale']) {
    for (const obligation of rows) {
      if (
        HIGH_RISK.has(String(obligation['risk_level'])) &&
        new Set(['uncovered', 'stale']).has(String(obligation['status']))
      ) {
        problems.push(
          'coverage: ' +
            `${obligationId(obligation)} ` +
            `${String(obligation['risk_level'])} obligation is ` +
            `${String(obligation['status'])}`,
        );
      }
    }
  }

  if (configRecord['require_covered_has_case_evidence']) {
    for (const obligation of rows) {
      if (obligation['status'] !== 'covered') continue;
      const coveredBy = asObj(obligation['covered_by']);
      if (!list(coveredBy['test_case_ids']).length) {
        problems.push(
          'coverage: ' +
            `${obligationId(obligation)} covered without case evidence`,
        );
      }
    }
  }

  if (configRecord['require_high_risk_na_has_waiver']) {
    for (const obligation of rows) {
      if (!HIGH_RISK.has(String(obligation['risk_level']))) continue;
      const status = obligation['status'];
      if (
        status !== 'not_applicable' &&
        status !== 'not_applicable_proposed'
      ) {
        continue;
      }
      const disposition = asObj(obligation['disposition']);
      const hasWaiver = Boolean(
        disposition['waiver_id'] || disposition['approved_by'],
      );
      const confirmed = disposition['confirmed'] === true;
      if (status === 'not_applicable_proposed' && !hasWaiver) {
        problems.push(
          'coverage: ' +
            `${obligationId(obligation)} high-risk N/A ` +
            'without approved waiver',
        );
      } else if (status === 'not_applicable' && !(confirmed || hasWaiver)) {
        problems.push(
          'coverage: ' +
            `${obligationId(obligation)} high-risk N/A ` +
            'is not confirmed',
        );
      }
    }
  }

  if (configRecord['require_no_high_risk_pending']) {
    for (const obligation of rows) {
      if (
        HIGH_RISK.has(String(obligation['risk_level'])) &&
        obligation['status'] === 'pending'
      ) {
        problems.push(
          'coverage: ' +
            `${obligationId(obligation)} ` +
            `${String(obligation['risk_level'])} obligation is pending`,
        );
      }
    }
  }

  if (configRecord['require_unique_obligation_ids']) {
    const counts = new Map<string, number>();
    for (const obligation of rows) {
      const id = obligationId(obligation);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    for (const [id, count] of counts) {
      if (count > 1) {
        problems.push(
          `coverage: duplicate obligation_id ${id} (${count})`,
        );
      }
    }
  }

  if (configRecord['require_summary_matches_details']) {
    problems.push(...checkSummaryCounts(ledgerRecord, rows));
  }

  return problems;
}

export function runConformance(
  runDir: string,
  options: ConformanceOptions = {},
): Obj {
  const invariants = asObj(loadJson(INVARIANTS));
  const artifacts = loadArtifacts(runDir);
  const runPath = join(runDir, 'run.json');
  let runMetadata: Obj | null = null;
  if (isFile(runPath)) {
    try {
      runMetadata = loadJson(runPath);
    } catch {
      runMetadata = null;
    }
  }
  const gateArtifacts: Record<string, Obj> = { ...artifacts };
  if (runMetadata !== null) {
    // 让门禁和覆盖不变量读取 run.json 的 coverage_profile。
    gateArtifacts['run'] = runMetadata;
  }
  const problems: string[] = [];
  const automation = isAutomationRun(artifacts);

  // 设计侧必需产物只约束设计/变更运行；自动化运行由独立不变量检查。
  if (!automation) {
    for (const artifactType of list(invariants['required_artifacts'])) {
      if (!(String(artifactType) in artifacts)) {
        problems.push(`missing artifact: ${String(artifactType)}`);
      }
    }
  }

  for (const [artifactType, data] of Object.entries(artifacts)) {
    let schema: string;
    try {
      schema = schemaForArtifact(artifactType, SCHEMAS_DIR);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
      continue;
    }
    for (const error of validateArtifact(data, schema, SCHEMAS_DIR)) {
      problems.push(`${artifactType}: ${error}`);
    }
  }

  const traceability = build_traceability(artifacts);
  let g1Status = 'skipped';
  if (!automation) {
    const traceabilityConfig = asObj(invariants['traceability']);
    if (traceabilityConfig['require_no_orphan_cases']) {
      for (const caseId of list(traceability['orphans']['test_cases'])) {
        problems.push(`orphan test case: ${String(caseId)}`);
      }
    }

    problems.push(...checkCoverageInvariants(gateArtifacts, invariants));

    const g1 = check_gate('G1', gateArtifacts);
    g1Status = String(g1['status']);
    if (g1['status'] !== invariants['expected_gate_g1']) {
      problems.push(
        `G1 expected ${String(invariants['expected_gate_g1'])}, ` +
          `got ${String(g1['status'])}`,
      );
    }
  } else {
    problems.push(
      ...checkAutomationInvariants(
        artifacts,
        runMetadata ?? {},
        runDir,
        options.baselineDir,
      ),
    );
  }

  return {
    fixture: invariants['fixture_id'],
    run_dir: runDir,
    g1: g1Status,
    traceability: traceability['coverage'],
    problems,
  };
}

function main(argv: string[]): number {
  let runDir: string | null = null;
  let baselineDir: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '-h' || flag === '--help') {
      console.log(
        'usage: run_conformance.ts --run-dir RUN_DIR ' +
          '[--baseline-dir BASELINE_DIR]',
      );
      return 0;
    }
    if (flag === '--run-dir') {
      const value = argv[index + 1];
      if (value === undefined) return 2;
      runDir = value;
      index += 1;
    } else if (flag.startsWith('--run-dir=')) {
      runDir = flag.slice('--run-dir='.length);
    } else if (flag === '--baseline-dir') {
      const value = argv[index + 1];
      if (value === undefined) return 2;
      baselineDir = value;
      index += 1;
    } else if (flag.startsWith('--baseline-dir=')) {
      baselineDir = flag.slice('--baseline-dir='.length);
    } else {
      return 2;
    }
  }
  if (runDir === null) {
    console.error('run_conformance.ts: error: --run-dir is required');
    return 2;
  }

  const result = runConformance(runDir, { baselineDir });
  console.log(JSON.stringify(result, null, 2));
  return list(result['problems']).length === 0 ? 0 : 1;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
