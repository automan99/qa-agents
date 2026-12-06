/** 产物生命周期迁移、内容封存和不可变性校验。 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';

import {
  canonicalJson,
  deepCopyPreservingNumbers,
  isDict,
  loadJson,
  pyRepr,
  pyStr,
  repoRoot,
  sha256File,
  sha256Text,
  utcNow,
  ValueError,
  writeJsonAtomic,
} from './common.js';
import {
  automationArtifactTypeForFile,
  automationGateFor,
  isAutomationArtifactType,
  readAutomationProfile,
} from './automation_profile.js';
import { automationCoverageContentHash } from './automation_coverage.js';
import { manifestContentHash } from './code_sync.js';
import { executionReportContentHash } from './execution_record.js';
import { runLock } from './locking.js';
import { safeJoinWithin } from './security.js';
import { schemaForArtifact, validateArtifact } from './validate.js';

export const ENVELOPE_FIELDS = new Set([
  'artifact_id',
  'artifact_type',
  'schema_version',
  'project_id',
  'task_id',
  'source_refs',
  'created_by',
  'created_at',
  'version',
  'content_hash',
  'status',
  'quality_status',
  'lineage',
  'supersedes',
]);

export const STATUSES = [
  'draft',
  'validating',
  'review_pending',
  'approved',
  'published',
  'superseded',
  'deprecated',
];

export const TRANSITIONS: Record<string, Set<string>> = {
  draft: new Set(['validating']),
  validating: new Set(['review_pending']),
  review_pending: new Set(['approved']),
  approved: new Set(['published']),
  published: new Set(['superseded', 'deprecated']),
  superseded: new Set(),
  deprecated: new Set(),
};

export const ANCILLARY_FILES = new Set([
  'module-groups.json',
  'module-plan.json',
  'module-progress.json',
  'change-plan.json',
  'assembly-narrative.json',
  'rule-conflicts.json',
  // 发布记录是运行级审计附件，不是 lifecycle 产物：它没有 draft → published
  // 的状态链，也不使用通用 content_hash 封套。放入 artifacts/ 时必须跳过
  // 通用生命周期校验，否则 publish 之后的 verify-lifecycle 必然误报。
  'publish-record.json',
  // 静态校验与执行预检报告同样是运行级审计附件：`status` 表达 pass/fail，
  // 不是 lifecycle 状态，content_hash 也排除 created_at 等易变字段。
  'code-validation-report.json',
  'preflight-report-ir.json',
]);

export const SCHEMAS_DIR = join(repoRoot(), 'schemas');
export const TRANSACTION_FILE = '.lifecycle-tx.json';
export const LEDGER_KEY_ENV = 'ATD_LEDGER_KEY';

type Dict = Record<string, unknown>;

function getOrNull(record: Dict, key: string): unknown {
  return key in record ? record[key] : null;
}

function pyTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (value === 0 || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

function valueOr<T>(record: Dict, key: string, fallback: T): unknown | T {
  return key in record ? record[key] : fallback;
}

function ledgerValue(entries: unknown, key: string): string {
  const payload = canonicalJson(entries);
  return createHmac('sha256', key).update(payload, 'utf8').digest('hex');
}

function signLedger(run: Dict): Dict {
  const key = process.env[LEDGER_KEY_ENV];
  if (key) {
    run['artifacts_signature'] = {
      algorithm: 'hmac-sha256',
      value: ledgerValue(valueOr(run, 'artifacts', []), key),
    };
  }
  return run;
}

function verifyLedgerSignature(run: Dict): string[] {
  const signature = valueOr(run, 'artifacts_signature', null);
  const key = process.env[LEDGER_KEY_ENV];
  if (key) {
    const artifacts = valueOr(run, 'artifacts', null);
    if (!pyTruthy(artifacts)) return [];
    if (!isDict(signature) || signature['algorithm'] !== 'hmac-sha256') {
      return ['缺少台账签名（已设置 ATD_LEDGER_KEY）'];
    }
    const expected = ledgerValue(valueOr(run, 'artifacts', []), key);
    const stored = pyStr(signature['value'] ?? '');
    if (!safeCompare(stored, expected)) {
      return ['台账签名不匹配'];
    }
  } else if (signature !== null) {
    return ['台账已签名，但未设置 ATD_LEDGER_KEY'];
  }
  return [];
}

function safeCompare(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function payloadOf(artifact: Dict): Dict {
  const payload = deepCopyPreservingNumbers(artifact) as Dict;
  for (const key of ENVELOPE_FIELDS) {
    delete payload[key];
  }
  return payload;
}

export function computeContentHash(artifact: Dict): string {
  return sha256Text(canonicalJson(payloadOf(artifact)));
}

export function sealArtifact<T extends Dict>(artifact: T): T {
  (artifact as Dict)['content_hash'] = computeContentHash(artifact);
  return artifact;
}

export function verifyContentHash(artifact: Dict): string[] {
  const expected = computeContentHash(artifact);
  const actual = valueOr(artifact, 'content_hash', null);
  if (actual !== expected) {
    const artifactId = valueOr(artifact, 'artifact_id', '<unknown>');
    return [
      `${pyStr(artifactId)}：content_hash 不匹配` +
        `（存储值 ${pyRepr(actual)}，期望值 ${pyRepr(expected)}）`,
    ];
  }
  return [];
}

export type AutomationArtifactKind =
  | 'code_manifest'
  | 'execution_report'
  | 'automation_review_report'
  | 'automation_coverage';

/** artifact_type → owning 哈希口径；未登记的类型继续使用通用封套口径。 */
const AUTOMATION_HASH_KINDS: Record<string, AutomationArtifactKind> = {
  code_manifest: 'code_manifest',
  execution_report_ir: 'execution_report',
  automation_review_report: 'automation_review_report',
  automation_coverage_ir: 'automation_coverage',
};

/** 取 POSIX/本地路径的最后一个片段。 */
function artifactFileName(relativePath: string): string {
  const slash = Math.max(relativePath.lastIndexOf('/'), relativePath.lastIndexOf(sep));
  return slash >= 0 ? relativePath.slice(slash + 1) : relativePath;
}

/**
 * 规范文件名是自动化产物族的权威锚。返回值：
 * - canonical：文件名对应的规范 artifact_type（非自动化文件为 null）；
 * - spoofed：文件是自动化产物但声明的 artifact_type 与之不符。
 */
function classifyArtifactByFile(
  relativePath: string,
  declaredType: string,
): { canonical: string | null; spoofed: boolean } {
  const canonical = automationArtifactTypeForFile(artifactFileName(relativePath));
  return {
    canonical,
    spoofed: canonical !== null && declaredType !== canonical,
  };
}

/**
 * 按产物族计算应有的 content_hash：自动化产物使用 owning 模块口径，其他
 * 产物使用通用信封口径。迁移/校验必须共用该函数，避免用错口径重封存。
 */
export function expectedArtifactContentHash(artifact: Dict): string {
  const artifactType = pyStr(valueOr(artifact, 'artifact_type', ''));
  const kind = AUTOMATION_HASH_KINDS[artifactType];
  return kind === undefined
    ? computeContentHash(artifact)
    : automationArtifactHash(kind, artifact);
}

/**
 * 按产物族重算 content_hash：自动化产物使用 owning 模块口径，其他产物使用
 * 通用信封口径。`verifyLifecycle` 必须走这里，否则 code-manifest /
 * execution-report / coverage 在审批后必然被通用口径误报。
 */
export function verifyArtifactContentHash(
  artifact: Dict,
  relativePath?: string,
): string[] {
  const artifactType = pyStr(valueOr(artifact, 'artifact_type', ''));
  const classified =
    relativePath === undefined
      ? { canonical: null, spoofed: false }
      : classifyArtifactByFile(relativePath, artifactType);
  if (classified.spoofed) {
    const artifactId = valueOr(artifact, 'artifact_id', '<unknown>');
    return [
      `${pyStr(artifactId)}：artifact_type 被伪造` +
        `（文件 ${relativePath} 应为 ${pyStr(classified.canonical)}，` +
        `实际为 ${pyRepr(artifactType)}）`,
    ];
  }
  const effectiveType = classified.canonical ?? artifactType;
  const kind = AUTOMATION_HASH_KINDS[effectiveType];
  const expected =
    kind === undefined
      ? computeContentHash(artifact)
      : automationArtifactHash(kind, artifact);
  const actual = valueOr(artifact, 'content_hash', null);
  if (actual !== expected) {
    const artifactId = valueOr(artifact, 'artifact_id', '<unknown>');
    return [
      `${pyStr(artifactId)}：content_hash 不匹配` +
        `（存储值 ${pyRepr(actual)}，期望值 ${pyRepr(expected)}）`,
    ];
  }
  return [];
}

/** 自动化产物必须使用所属模块的 content_hash 口径，不能统一用通用信封口径。 */
export function automationArtifactHash(
  kind: AutomationArtifactKind,
  artifact: Dict,
): string {
  switch (kind) {
    case 'code_manifest':
      return manifestContentHash(artifact);
    case 'execution_report':
      return executionReportContentHash(artifact);
    case 'automation_coverage':
      return automationCoverageContentHash(artifact);
    case 'automation_review_report':
      return computeContentHash(artifact);
  }
}

/**
 * 自动化产物专用状态迁移：直接进入 approved，并用 owning 口径重算哈希。
 * 通用 `transitionArtifact` 会用 `computeContentHash` 重封存，破坏
 * code-manifest/execution-report/coverage 的既有哈希口径。
 */
export function transitionAutomationArtifact(
  artifact: Dict,
  kind: AutomationArtifactKind,
  target: string,
  qualityStatus?: string | null,
): Dict {
  if (target !== 'approved') {
    throw new ValueError(`自动化产物只支持迁移到 approved：${target}`);
  }
  const current = pyStr(valueOr(artifact, 'status', null));
  if (['published', 'superseded', 'deprecated'].includes(current)) {
    throw new ValueError(`自动化产物当前状态不可批准：${current}`);
  }
  const quality = qualityStatus ?? valueOr(artifact, 'quality_status', null);
  if (quality !== 'passed') {
    throw new ValueError(
      "批准要求 quality_status 为 'passed'，" + `实际为 ${pyRepr(quality)}`,
    );
  }
  const currentHash = automationArtifactHash(kind, artifact);
  const declared = valueOr(artifact, 'content_hash', null);
  if (declared !== currentHash) {
    throw new ValueError(
      `自动化产物 ${kind} 的 content_hash 与所属模块口径不一致` +
        `（存储值 ${pyRepr(declared)}，期望值 ${pyRepr(currentHash)}）`,
    );
  }
  const result = deepCopyPreservingNumbers(artifact) as Dict;
  result['status'] = 'approved';
  result['quality_status'] = 'passed';
  result['content_hash'] = automationArtifactHash(kind, result);
  return result;
}

/** 这些自动化产物的哈希口径与通用 `computeContentHash` 不同，禁止通用迁移。 */
const AUTOMATION_OWNING_HASH_TYPES = new Set([
  'code_manifest',
  'execution_report_ir',
  'automation_coverage_ir',
]);

export function validateTransition(current: string, target: string): string[] {
  if (!(current in TRANSITIONS)) {
    return [`未知的当前状态：${pyRepr(current)}`];
  }
  if (!STATUSES.includes(target)) {
    return [`未知的目标状态：${pyRepr(target)}`];
  }
  if (!TRANSITIONS[current].has(target)) {
    return [`非法状态迁移：${current} -> ${target}`];
  }
  return [];
}

export function transitionArtifact(
  artifact: Dict,
  target: string,
  qualityStatus?: string | null,
): Dict {
  const artifactType = pyStr(valueOr(artifact, 'artifact_type', ''));
  if (AUTOMATION_OWNING_HASH_TYPES.has(artifactType)) {
    throw new ValueError(
      `自动化产物 ${artifactType} 必须使用 approve-automation-artifacts ` +
        '按所属模块口径批准；通用 transitionArtifact 会用错哈希口径',
    );
  }
  const current = pyStr(valueOr(artifact, 'status', null));
  const errors = validateTransition(current, target);
  if (errors.length > 0) {
    throw new ValueError(errors.join('; '));
  }

  const result = deepCopyPreservingNumbers(artifact) as Dict;
  if (target === 'validating') {
    const artifactType = pyStr(valueOr(result, 'artifact_type', ''));
    const schemaErrors = validateArtifact(
      result,
      schemaForArtifact(artifactType, SCHEMAS_DIR),
      SCHEMAS_DIR,
    );
    if (schemaErrors.length > 0) {
      throw new ValueError('产物未通过 schema 校验：' + schemaErrors.join('; '));
    }
    sealArtifact(result);
  }

  if (target === 'review_pending' || target === 'approved' || target === 'published') {
    const hashErrors = verifyContentHash(result);
    if (hashErrors.length > 0) {
      throw new ValueError(hashErrors.join('; '));
    }
  }

  if (target === 'approved') {
    const quality = qualityStatus || valueOr(result, 'quality_status', null);
    if (quality !== 'passed') {
      throw new ValueError(
        "批准要求 quality_status 为 'passed'，" + `实际为 ${pyRepr(quality)}`,
      );
    }
    result['quality_status'] = 'passed';
  } else if (qualityStatus !== undefined && qualityStatus !== null) {
    result['quality_status'] = qualityStatus;
  }

  result['status'] = target;
  return result;
}

/** 发布门禁：自动化 profile 优先，否则 change → C-G4，其他 → G5。 */
export function publishGateForRun(run: Dict): string {
  const automation = automationGateFor(readAutomationProfile(run), 'publish');
  if (automation !== null) return automation;
  return run['dag'] === 'change' ? 'C-G4' : 'G5';
}

/** 批准门禁：自动化 profile 优先，否则 change → C-G4，其他 → G4。 */
export function approvalGateForRun(run: Dict): string {
  const automation = automationGateFor(readAutomationProfile(run), 'approval');
  if (automation !== null) return automation;
  return run['dag'] === 'change' ? 'C-G4' : 'G4';
}

export type GateStage = 'approval' | 'publish';

/**
 * 某个产物在指定阶段允许使用的门禁集合。
 *
 * - 自动化产物：full → E-G4/E-G5；incremental → E-C-G4/E-C-G5；
 *   profile 缺失/禁用时返回空集合（fail closed，禁止退回设计门禁）。
 * - 设计/变更产物：保持原映射（change → C-G4，其他 → G4/G5），
 *   因此自动化门禁不能用于设计产物。
 */
export function allowedGatesForRun(
  run: Dict,
  artifactType: string | null | undefined,
  stage: GateStage,
  relativePath?: string,
): string[] {
  // 已知文件名优先于可被改写的 artifact_type 字段。
  const canonical =
    relativePath === undefined
      ? null
      : automationArtifactTypeForFile(artifactFileName(relativePath));
  const effectiveType = canonical ?? artifactType;
  if (isAutomationArtifactType(effectiveType)) {
    const profile = readAutomationProfile(run);
    if (profile === null || !profile.enabled || profile.scope === 'off') {
      return [];
    }
    if (profile.scope === 'full') {
      return [stage === 'approval' ? 'E-G4' : 'E-G5'];
    }
    return [stage === 'approval' ? 'E-C-G4' : 'E-C-G5'];
  }
  if (run['dag'] === 'change') return ['C-G4'];
  return [stage === 'approval' ? 'G4' : 'G5'];
}

function gatePassed(runDir: string, run: Dict, gate?: string): boolean {
  const targetGate = gate || publishGateForRun(run);
  const gates = valueOr(run, 'gates', null);
  const recorded = isDict(gates) ? gates[targetGate] : undefined;
  if (recorded === 'pass') return true;
  const path = join(runDir, 'gates', `${targetGate}.json`);
  if (!existsSync(path)) return false;
  return loadJson(path)['status'] === 'pass';
}

function jsonFiles(directory: string): string[] {
  if (!existsSync(directory) || !statSync(directory).isDirectory()) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .map((name) => join(directory, name))
    .sort();
}

function containsItem(haystack: unknown, needle: string): boolean {
  if (Array.isArray(haystack)) {
    return haystack.some((item) => item === needle);
  }
  if (typeof haystack === 'string') return haystack.includes(needle);
  return false;
}

function reviewEvidenceErrors(
  runDir: string,
  run: Dict,
  artifactId?: string,
): string[] {
  const artifactsDir = join(runDir, 'artifacts');
  const errors: string[] = [];
  const automationProfile = readAutomationProfile(run);
  const automationEnabled = automationProfile !== null && automationProfile.enabled;
  const changeRun = run['dag'] === 'change';
  const expectedType = automationEnabled
    ? 'automation_review_report'
    : changeRun
      ? 'regression_report'
      : 'review_report';
  let reports: Array<{ path: string; data: Dict }> = [];

  for (const path of jsonFiles(artifactsDir)) {
    let data: Dict;
    try {
      data = loadJson(path);
    } catch {
      continue;
    }
    if (data['artifact_type'] === expectedType) {
      reports.push({ path, data });
    }
  }

  if ((automationEnabled || !changeRun) && artifactId) {
    const targeted = reports.filter(({ data }) =>
      containsItem(valueOr(data, 'target_artifacts', []), artifactId),
    );
    if (targeted.length > 0) {
      reports = targeted;
    }
  }

  for (const { path, data } of reports) {
    const name = path.slice(path.lastIndexOf(sep) + 1);
    if (data['verdict'] !== 'pass') {
      errors.push(`${name}：结论为 ${pyRepr(valueOr(data, 'verdict', null))}，不是 'pass'`);
    }
    if (automationEnabled) {
      const findings = valueOr(data, 'findings', []);
      const hasBlocker =
        Array.isArray(findings) &&
        findings.some((finding) => isDict(finding) && finding['severity'] === 'blocker');
      if (hasBlocker) {
        errors.push(`${name}：存在阻塞项`);
      }
    } else if (changeRun) {
      if (data['review_status'] !== 'COMPLETE') {
        errors.push(`${name}：review_status 不是 COMPLETE`);
      }
      if (!pyTruthy(valueOr(data, 'unaffected_assets_verified', null))) {
        errors.push(`${name}：未验证未受影响资产保持不变`);
      }
      if (pyTruthy(valueOr(data, 'regressions', null))) {
        errors.push(`${name}：存在回归项`);
      }
    } else {
      if (data['review_status'] !== 'complete') {
        errors.push(`${name}：review_status 不是 complete`);
      }
      if (pyTruthy(valueOr(data, 'blockers', null))) {
        errors.push(`${name}：存在阻塞项`);
      }
    }
  }

  if (reports.length === 0) {
    const labels: Record<string, string> = {
      review_report: '评审报告',
      regression_report: '回归报告',
      automation_review_report: '自动化评审报告',
    };
    const label = labels[expectedType] ?? expectedType;
    errors.push(`批准缺少${label}`);
  }
  return errors;
}

function updateLedger(run: Dict, artifact: Dict, relativePath: string): void {
  const entry: Dict = {
    artifact_id: getOrNull(artifact, 'artifact_id'),
    path: relativePath,
    version: getOrNull(artifact, 'version'),
    status: getOrNull(artifact, 'status'),
    content_hash: getOrNull(artifact, 'content_hash'),
    updated_at: utcNow(),
  };
  const existing = valueOr(run, 'artifacts', []);
  const ledger = (Array.isArray(existing) ? existing : []).filter((item) => {
    if (!isDict(item)) return false;
    return (
      item['artifact_id'] !== entry['artifact_id'] &&
      item['path'] !== relativePath
    );
  });
  ledger.push(entry);
  run['artifacts'] = ledger;
  signLedger(run);
}

/**
 * 把已落盘的产物登记进 run.json 的生命周期台账。
 *
 * 调用方必须已持有 `runLock`，并在登记后自行写回 run.json；本函数只修改
 * 传入的内存对象（含 HMAC 签名），不取锁，避免同进程重入死锁。自动化审批
 * 需要在同一个锁内同时写产物与台账，因此不能复用 `transitionArtifactInRun`。
 */
export function recordLedgerEntry(
  run: Dict,
  artifact: Dict,
  relativePath: string,
): void {
  updateLedger(run, artifact, relativePath);
}

function isInside(parent: string, child: string): boolean {
  const relative = child.slice(parent.length);
  if (!child.startsWith(parent)) return false;
  if (child === parent) return true;
  return relative.startsWith(sep) || relative.startsWith('/');
}

function recoverLifecycleLocked(runDir: string): string[] {
  const txPath = join(runDir, TRANSACTION_FILE);
  if (!existsSync(txPath)) return [];
  let tx: Dict;
  try {
    tx = loadJson(txPath);
  } catch {
    removeIfExists(txPath);
    return [];
  }

  const recovered: string[] = [];
  try {
    const relative = pyStr(valueOr(tx, 'artifact_path', ''));
    const artifactPath = resolve(join(runDir, relative));
    if (!isInside(resolve(runDir), artifactPath)) {
      throw new ValueError('路径越界');
    }
    if (statSync(artifactPath).isFile()) {
      const data = loadJson(artifactPath);
      if (
        data['artifact_id'] === tx['artifact_id'] &&
        data['content_hash'] === tx['content_hash']
      ) {
        const run = loadJson(join(runDir, 'run.json'));
        updateLedger(run, data, relative);
        run['updated_at'] = utcNow();
        writeJsonAtomic(join(runDir, 'run.json'), run);
        recovered.push(relative);
      }
    }
  } catch {
    /* 忽略无法恢复的事务 */
  } finally {
    removeIfExists(txPath);
  }
  return recovered;
}

function removeIfExists(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function recoverLifecycle(runDir: string): string[] {
  return runLock(runDir, () => recoverLifecycleLocked(runDir));
}

function gateOverrideOf(value?: string | null): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export function transitionArtifactInRun(
  runDir: string,
  artifactPath: string,
  target: string,
  qualityStatus?: string | null,
  gateOverride?: string | null,
): Dict {
  const resolvedRunDir = resolve(runDir);
  const resolvedArtifact = resolve(artifactPath);
  if (!isInside(resolvedRunDir, resolvedArtifact)) {
    throw new ValueError(`产物不在运行目录内：${resolvedArtifact}`);
  }
  if (!existsSync(resolvedArtifact) || !statSync(resolvedArtifact).isFile()) {
    throw Object.assign(new Error(resolvedArtifact), { code: 'ENOENT' });
  }
  const relative = relativePosix(resolvedRunDir, resolvedArtifact);

  return runLock(resolvedRunDir, () => {
    recoverLifecycleLocked(resolvedRunDir);
    const run = loadJson(join(resolvedRunDir, 'run.json'));
    const artifact = loadJson(resolvedArtifact);
    const override = gateOverrideOf(gateOverride);
    const declaredType = pyStr(valueOr(artifact, 'artifact_type', ''));
    const classified = classifyArtifactByFile(relative, declaredType);
    if (classified.spoofed) {
      throw new ValueError(
        `拒绝伪造的 artifact_type：${relative} 必须是 ` +
          `${pyStr(classified.canonical)}，实际为 ${pyRepr(declaredType)}`,
      );
    }
    const artifactType = classified.canonical ?? declaredType;
    const stage: GateStage = target === 'published' ? 'publish' : 'approval';
    const allowedGates = allowedGatesForRun(run, artifactType, stage, relative);

    // 显式 --gate 只能收紧，不能跨产物族或跨 scope 绕过推导门禁。
    if (override !== null && !allowedGates.includes(override)) {
      throw new ValueError(
        `不允许的门禁覆盖：${override}；产物 ${artifactType || '<unknown>'} ` +
          `在 ${stage} 阶段允许的门禁为 ` +
          `${allowedGates.length > 0 ? allowedGates.join(', ') : '<无>'}`,
      );
    }

    const requiresGate = target === 'approved' || target === 'published';
    if (requiresGate && allowedGates.length === 0) {
      throw new ValueError(
        `无法${target === 'approved' ? '批准' : '发布'}：产物 ` +
          `${artifactType || '<unknown>'} 没有可用的门禁` +
          '（automation profile 未启用或 scope=off）',
      );
    }
    const gate = override ?? allowedGates[0];

    if (target === 'approved' && !gatePassed(resolvedRunDir, run, gate)) {
      throw new ValueError(
        '无法批准：评审门禁 ' + `${gate} 尚未通过`,
      );
    }
    if (target === 'approved') {
      const rawId = valueOr(artifact, 'artifact_id', null);
      const artifactId =
        rawId === null || rawId === undefined ? undefined : pyStr(rawId);
      const reviewErrors = reviewEvidenceErrors(
        resolvedRunDir,
        run,
        artifactId,
      );
      if (reviewErrors.length > 0) {
        throw new ValueError('无法批准：' + reviewErrors.join('; '));
      }
    }

    if (target === 'published' && !gatePassed(resolvedRunDir, run, gate)) {
      throw new ValueError(
        `无法发布：必需的门禁 ${gate} 尚未通过`,
      );
    }

    const updated = transitionArtifact(artifact, target, qualityStatus);
    writeJsonAtomic(join(resolvedRunDir, TRANSACTION_FILE), {
      artifact_path: relative,
      artifact_id: getOrNull(updated, 'artifact_id'),
      content_hash: getOrNull(updated, 'content_hash'),
    });
    writeJsonAtomic(resolvedArtifact, updated);
    updateLedger(run, updated, relative);
    run['updated_at'] = utcNow();
    writeJsonAtomic(join(resolvedRunDir, 'run.json'), run);
    removeIfExists(join(resolvedRunDir, TRANSACTION_FILE));
    return updated;
  });
}

function relativePosix(parent: string, child: string): string {
  let relative = child.slice(parent.length);
  while (relative.startsWith('/') || relative.startsWith(sep)) {
    relative = relative.slice(1);
  }
  return relative.split(sep).join('/');
}

export interface VerifyLifecycleOptions {
  strict?: boolean;
  baselineDir?: string | null;
}

function normalizeVerifyOptions(
  strictOrOptions: boolean | VerifyLifecycleOptions | undefined,
  baselineDir?: string | null,
): VerifyLifecycleOptions {
  if (typeof strictOrOptions === 'boolean') {
    return { strict: strictOrOptions, baselineDir: baselineDir ?? null };
  }
  return strictOrOptions ?? {};
}

export function verifyLifecycle(
  runDir: string,
  strictOrOptions?: boolean | VerifyLifecycleOptions,
  baselineDir?: string | null,
): Dict {
  const options = normalizeVerifyOptions(strictOrOptions, baselineDir);
  const strict = options.strict ?? false;
  const errors: string[] = [];
  let checked = 0;

  const ledger: Record<string, Dict> = {};
  const runPath = join(runDir, 'run.json');
  if (existsSync(runPath)) {
    const run = loadJson(runPath);
    errors.push(...verifyLedgerSignature(run));
    const artifacts = valueOr(run, 'artifacts', []);
    if (Array.isArray(artifacts)) {
      for (const item of artifacts) {
        if (isDict(item) && item['artifact_id']) {
          ledger[pyStr(item['artifact_id'])] = item;
        }
      }
    }
  }

  const artifactsDir = join(runDir, 'artifacts');
  if (existsSync(artifactsDir) && statSync(artifactsDir).isDirectory()) {
    for (const path of jsonFiles(artifactsDir)) {
      const name = path.slice(path.lastIndexOf(sep) + 1);
      if (ANCILLARY_FILES.has(name)) continue;
      let data: Dict;
      try {
        data = loadJson(path);
      } catch {
        errors.push(`${name}：JSON 无效`);
        continue;
      }
      const artifactType = valueOr(data, 'artifact_type', null);
      if (!artifactType) continue;
      checked += 1;
      const status = valueOr(data, 'status', null);
      if (!STATUSES.includes(pyStr(status)) || status === null) {
        errors.push(`${name}：未知状态 ${pyRepr(status)}`);
        continue;
      }
      if (status !== 'draft' || strict) {
        for (const error of verifyArtifactContentHash(data, name)) {
          errors.push(`${name}: ${error}`);
        }
      }
      const artifactId = valueOr(data, 'artifact_id', null);
      const entry = artifactId ? ledger[pyStr(artifactId)] : undefined;
      if (status !== 'draft') {
        if (entry === undefined) {
          errors.push(`${name}：缺少生命周期记录：${pyRepr(artifactId)}`);
        } else if (entry['content_hash'] !== data['content_hash']) {
          errors.push(
            `${name}：content_hash 与最近记录的生命周期值不一致`,
          );
        }
      }
    }
  }

  if (options.baselineDir !== undefined && options.baselineDir !== null) {
    const baselineRoot = options.baselineDir;
    // 自动化基线优先使用 automation-baseline-manifest.json；不存在时才回退
    // 设计/变更基线的 manifest.json。
    const automationManifestPath = join(
      baselineRoot,
      'automation-baseline-manifest.json',
    );
    const legacyManifestPath = join(baselineRoot, 'manifest.json');
    let manifestPath = legacyManifestPath;
    const automationManifest =
      existsSync(automationManifestPath) && statSync(automationManifestPath).isFile();
    if (automationManifest) {
      manifestPath = automationManifestPath;
    }
    if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) {
      errors.push(`缺少基线 manifest.json：${baselineRoot}`);
    } else {
      const manifest = loadJson(manifestPath);
      const listed = new Set<string>();
      const files = valueOr(manifest, 'files', []);
      if (Array.isArray(files)) {
        for (const entry of files) {
          if (!isDict(entry) || !entry['path']) continue;
          const relative = pyStr(entry['path']);
          let target: string;
          try {
            target = safeJoinWithin(baselineRoot, relative);
          } catch {
            errors.push(`基线 manifest 路径越界：${relative}`);
            continue;
          }
          listed.add(relative);
          if (!existsSync(target) || !statSync(target).isFile()) {
            errors.push(`基线 manifest 引用了缺失文件：${relative}`);
          } else if (entry['sha256'] !== sha256File(target)) {
            errors.push(`基线 manifest 哈希不匹配：${relative}`);
          }
        }
      }
      for (const path of walkFiles(baselineRoot)) {
        const name = path.slice(path.lastIndexOf(sep) + 1);
        if (name === 'manifest.json') continue;
        if (name === 'automation-baseline-manifest.json') continue;
        const relative = relativePosix(baselineRoot, path);
        if (!listed.has(relative)) {
          errors.push(`基线包含未列出的文件：${relative}`);
        }
      }
    }

    // 自动化基线的完整性由 manifest files[] 的 sha256 证明；其产物使用
    // deterministicHash / manifestContentHash 等与 computeContentHash 不同的
    // 口径，不能再跑通用 content_hash 校验，否则 pristine 基线必然误报。
    const baselineArtifacts = join(baselineRoot, 'artifacts');
    if (
      !automationManifest &&
      existsSync(baselineArtifacts) &&
      statSync(baselineArtifacts).isDirectory()
    ) {
      for (const path of jsonFiles(baselineArtifacts)) {
        const name = path.slice(path.lastIndexOf(sep) + 1);
        let data: Dict;
        try {
          data = loadJson(path);
        } catch {
          errors.push(`基线 ${name}：JSON 无效`);
          continue;
        }
        if (!valueOr(data, 'artifact_type', null)) continue;
        checked += 1;
        for (const error of verifyContentHash(data)) {
          errors.push(`基线 ${name}：${error}`);
        }
      }
    }
  }

  return {
    status: errors.length === 0 ? 'pass' : 'fail',
    checked,
    errors,
  };
}

function walkFiles(root: string): string[] {
  const results: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) results.push(full);
    }
  }
  return results.sort();
}
