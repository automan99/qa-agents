/** 把旧式运行迁移到标准内容哈希、生命周期台账和覆盖义务 profile。 */
import { createHmac } from 'node:crypto';
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadRunArtifacts } from './artifacts.js';
import { readAutomationProfile } from './automation_profile.js';
import {
  canonicalJson,
  isDict,
  loadJson,
  pyJsonDumps,
  pyStr,
  repoRoot,
  utcNow,
  writeJsonAtomic,
} from './common.js';
import {
  build_ledger,
  collect_exclusions,
  derive_obligations,
  load_catalog,
} from './coverage.js';
import {
  computeContentHash,
  LEDGER_KEY_ENV,
  sealArtifact,
  TRANSACTION_FILE,
  verifyContentHash,
} from './lifecycle.js';
import { runLock } from './locking.js';

type Obj = Record<string, any>;

const ROOT = repoRoot();
const COVERAGE_CATALOG = join(ROOT, 'coverage', 'catalog.yaml');
export const COVERAGE_PROFILE = 'obligation-v1';
export const COVERAGE_MIGRATION_NAME = 'coverage-profile-v1';
export const COVERAGE_LEDGER_FILE = 'coverage-obligation-ir.json';
export const COVERAGE_LEDGER_ARTIFACT = 'coverage_obligation_ir';

export const MIGRATION_NAME = 'lifecycle-hash-v1';
export const ANCILLARY_FILES = new Set([
  'module-groups.json',
  'module-plan.json',
  'module-progress.json',
  'change-plan.json',
  'assembly-narrative.json',
  'rule-conflicts.json',
  // 与 lifecycle.ANCILLARY_FILES 保持一致：发布记录没有 lifecycle 封套。
  'publish-record.json',
]);

function relativePosix(parent: string, child: string): string {
  let relative = child.slice(parent.length);
  while (relative.startsWith('/') || relative.startsWith(sep)) {
    relative = relative.slice(1);
  }
  return relative.split(sep).join('/');
}

function getOrNull(record: Obj, key: string): unknown {
  return key in record ? record[key] : null;
}

function pyTruthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (value === 0 || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

function _ledgerValue(entries: unknown, key: string): string {
  return createHmac('sha256', key)
    .update(canonicalJson(entries), 'utf8')
    .digest('hex');
}

function _signLedger(run: Obj): void {
  const key = process.env[LEDGER_KEY_ENV];
  if (key) {
    run['artifacts_signature'] = {
      algorithm: 'hmac-sha256',
      value: _ledgerValue(getOrNull(run, 'artifacts') ?? [], key),
    };
  }
}

/**
 * 复刻 lifecycle 私有台账更新（生命周期分片未导出该名字）。
 * 必须在已持有 run_lock 时调用。
 */
function updateLedger(run: Obj, artifact: Obj, relativePath: string): void {
  const entry: Obj = {
    artifact_id: getOrNull(artifact, 'artifact_id'),
    path: relativePath,
    version: getOrNull(artifact, 'version'),
    status: getOrNull(artifact, 'status'),
    content_hash: getOrNull(artifact, 'content_hash'),
    updated_at: utcNow(),
  };
  const existing = getOrNull(run, 'artifacts');
  const ledger = (Array.isArray(existing) ? existing : []).filter((item) => {
    if (!isDict(item)) return false;
    return (
      item['artifact_id'] !== entry['artifact_id'] &&
      item['path'] !== relativePath
    );
  });
  ledger.push(entry);
  run['artifacts'] = ledger;
  _signLedger(run);
}

function isInside(parent: string, child: string): boolean {
  if (child === parent) return true;
  return child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/** 复刻 lifecycle 的未决事务恢复；调用方需持有锁。 */
function recoverLifecycleLocked(runDir: string): string[] {
  const txPath = join(runDir, TRANSACTION_FILE);
  if (!existsSync(txPath)) return [];
  let tx: Obj;
  try {
    tx = loadJson(txPath);
  } catch {
    removeIfExists(txPath);
    return [];
  }

  const recovered: string[] = [];
  try {
    const relative = pyStr(getOrNull(tx, 'artifact_path') ?? '');
    const artifactPath = resolve(join(runDir, relative));
    if (!isInside(resolve(runDir), artifactPath)) {
      throw new Error('路径越界');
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

function artifactJsonNames(directory: string): string[] {
  if (!existsSync(directory) || !statSync(directory).isDirectory()) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort();
}

/** 封存旧式非草稿产物，并补齐缺失的台账条目。默认只做 dry-run。 */
export function migrate_run(runDir: string, apply = false): Obj {
  const resolvedRunDir = resolve(runDir);
  const actions: Obj[] = [];
  const errors: string[] = [];

  runLock(resolvedRunDir, () => {
    recoverLifecycleLocked(resolvedRunDir);
    const run = loadJson(join(resolvedRunDir, 'run.json'));
    const ledger: Record<string, Obj> = {};
    const runArtifacts = getOrNull(run, 'artifacts');
    for (const item of Array.isArray(runArtifacts) ? runArtifacts : []) {
      if (isDict(item) && item['artifact_id']) {
        ledger[String(item['artifact_id'])] = item;
      }
    }

    const artifactsDir = join(resolvedRunDir, 'artifacts');
    let automationBackfilled = false;
    if (
      apply &&
      readAutomationProfile(run) === null &&
      (existsSync(join(artifactsDir, 'automation-design-ir.json')) ||
        existsSync(join(artifactsDir, 'execution-report-ir.json')))
    ) {
      // 旧运行已有自动化产物但没有 capability_profile：回填 derived profile，
      // 不改动 capability_profile 的其他键。
      const capabilityProfile = isDict(run['capability_profile'])
        ? { ...run['capability_profile'] }
        : {};
      capabilityProfile['automation'] = {
        enabled: true,
        scope: 'full',
        scenes: ['common'],
        execution_adapter: 'pytest-local',
        profile_source: 'migrate',
      };
      run['capability_profile'] = capabilityProfile;
      automationBackfilled = true;
    }

    for (const name of artifactJsonNames(artifactsDir)) {
      if (ANCILLARY_FILES.has(name)) continue;
      const path = join(artifactsDir, name);
      let data: Obj;
      try {
        data = loadJson(path);
      } catch {
        errors.push(`${name}：JSON 无效`);
        continue;
      }
      if (!data['artifact_type']) continue;
      const relative = relativePosix(resolvedRunDir, path);
      const artifactId = data['artifact_id'];
      const action: Obj = {
        artifact_id: artifactId ?? null,
        path: relative,
        status: data['status'] ?? null,
        sealed: false,
        ledger_added: false,
      };
      if (data['status'] === 'draft') {
        actions.push(action);
        continue;
      }
      if (!artifactId) {
        errors.push(`${relative}：非草稿产物缺少 artifact_id`);
        actions.push(action);
        continue;
      }

      const expected = computeContentHash(data);
      let current = data['content_hash'];
      const entry = ledger[String(artifactId)];
      if (current !== expected) {
        if (entry !== undefined) {
          errors.push(
            `${relative}：content_hash 与台账不一致；` +
              '拒绝迁移可能被篡改的产物',
          );
          actions.push(action);
          continue;
        }
        action['sealed'] = true;
        if (apply) {
          data['content_hash'] = expected;
          writeJsonAtomic(path, data);
        }
        current = expected;
      }

      if (entry === undefined) {
        action['ledger_added'] = true;
        if (apply) {
          updateLedger(run, data, relative);
        }
      } else if (entry['content_hash'] !== current) {
        errors.push(`${relative}：迁移后台账 content_hash 不一致`);
      }
      actions.push(action);
    }

    const changed = actions.some(
      (action) => action['sealed'] || action['ledger_added'],
    );
    if (apply && (changed || automationBackfilled)) {
      if (changed) {
        const migrations = Array.isArray(run['migrations']) ? run['migrations'] : [];
        migrations.push({ name: MIGRATION_NAME, applied_at: utcNow() });
        run['migrations'] = migrations;
        run['updated_at'] = utcNow();
      }
      writeJsonAtomic(join(resolvedRunDir, 'run.json'), run);
    }
  });

  return {
    status: errors.length === 0 ? 'pass' : 'fail',
    applied: apply,
    migration: MIGRATION_NAME,
    actions,
    errors,
  };
}

/** 报告任何哈希已与载荷对不上的产物。 */
export function verify_run(runDir: string): string[] {
  const errors: string[] = [];
  const artifactsDir = join(runDir, 'artifacts');
  for (const name of artifactJsonNames(artifactsDir)) {
    if (ANCILLARY_FILES.has(name)) continue;
    const path = join(artifactsDir, name);
    let data: Obj;
    try {
      data = loadJson(path);
    } catch {
      errors.push(`${name}：JSON 无效`);
      continue;
    }
    if (data['artifact_type']) {
      for (const error of verifyContentHash(data)) {
        errors.push(`${name}: ${error}`);
      }
    }
  }
  return errors;
}

/* ------------------------------------------------------------------ */
/* 覆盖 profile 迁移                                                    */
/* ------------------------------------------------------------------ */

/** 移除覆盖治理自身产物和运行元数据，只保留可推导义务的来源 IR。 */
function _coverageSourceArtifacts(artifacts: Obj): Obj {
  const result: Obj = {};
  for (const [key, value] of Object.entries(artifacts)) {
    if (
      !key.startsWith('coverage_') &&
      !['run', 'run_json', 'run_manifest', 'run_metadata'].includes(key)
    ) {
      result[key] = value;
    }
  }
  return result;
}

/** 记录来源中已废弃的行，避免分母在迁移时被静默删除。 */
function _deprecatedExclusions(artifacts: Obj): Obj[] {
  return collect_exclusions(artifacts);
}

function _buildCoverageArtifact(
  run: Obj,
  ledger: Obj,
  existing: unknown,
  generatedAt: string,
  catalogVersion: string,
): Obj {
  const envelope: Obj = isDict(existing) ? existing : {};
  const runId = String(pyTruthy(run['run_id']) ? run['run_id'] : 'RUN');
  const artifact: Obj = { ...ledger };
  artifact['artifact_id'] =
    envelope['artifact_id'] || `COB-IR-${runId}`;
  artifact['artifact_type'] = COVERAGE_LEDGER_ARTIFACT;
  artifact['schema_version'] = envelope['schema_version'] || '1.0';
  artifact['project_id'] = String(
    envelope['project_id'] || run['project_id'] || 'UNKNOWN',
  );
  artifact['task_id'] = String(
    envelope['task_id'] || run['task_id'] || runId,
  );
  artifact['source_refs'] = envelope['source_refs'] || [
    { document: 'coverage-catalog', version: catalogVersion },
  ];
  artifact['created_by'] = envelope['created_by'] || 'atd-migrate';
  artifact['created_at'] = envelope['created_at'] || generatedAt;
  artifact['version'] = envelope['version'] || 1;
  artifact['status'] = envelope['status'] || 'draft';
  artifact['quality_status'] = envelope['quality_status'] || 'pending';
  artifact['lineage'] = envelope['lineage'] || [];
  artifact['supersedes'] =
    'supersedes' in envelope ? envelope['supersedes'] : null;
  sealArtifact(artifact);
  return artifact;
}

function emptyObject(value: unknown): Obj {
  return isDict(value) && Object.keys(value).length > 0 ? value : {};
}

function _coverageMigrationLocked(runDir: string, apply: boolean): Obj {
  const runPath = join(runDir, 'run.json');
  const errors: string[] = [];
  if (!existsSync(runPath) || !statSync(runPath).isFile()) {
    return {
      status: 'fail',
      applied: false,
      migration: COVERAGE_MIGRATION_NAME,
      coverage_profile: COVERAGE_PROFILE,
      actions: [],
      summary: {},
      pending: [],
      exclusions: [],
      errors: [`缺少 run.json：${runPath}`],
    };
  }

  let run: Obj | null;
  try {
    run = loadJson(runPath);
  } catch {
    run = null;
  }
  if (!isDict(run)) {
    return {
      status: 'fail',
      applied: false,
      migration: COVERAGE_MIGRATION_NAME,
      coverage_profile: COVERAGE_PROFILE,
      actions: [],
      summary: {},
      pending: [],
      exclusions: [],
      errors: ['run.json：顶层必须是对象'],
    };
  }

  const artifacts = loadRunArtifacts(runDir);
  const sourceArtifacts = _coverageSourceArtifacts(artifacts);
  const generatedAt =
    typeof run['created_at'] === 'string' && run['created_at']
      ? run['created_at']
      : '1970-01-01T00:00:00Z';

  let ledger: Obj = {};
  let catalogVersion = 'unknown';
  try {
    const catalog = load_catalog(COVERAGE_CATALOG);
    catalogVersion = String(
      pyTruthy(catalog['catalog_version']) ? catalog['catalog_version'] : 'unknown',
    );
    const obligations = derive_obligations(sourceArtifacts, catalog);
    ledger = build_ledger(obligations, sourceArtifacts, {
      catalog_version: catalogVersion,
      generated_at: generatedAt,
    });
    ledger['exclusions'] = _deprecatedExclusions(sourceArtifacts);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`覆盖义务生成失败：${message}`);
    catalogVersion = 'unknown';
  }

  if (Object.keys(ledger).length === 0 && errors.length === 0) {
    errors.push('覆盖义务生成失败：台账为空');
  }
  if (errors.length === 0 && Object.keys(sourceArtifacts).length === 0) {
    errors.push(
      '没有可解析的结构化来源 IR；拒绝写入零分母台账以免伪造覆盖',
    );
  }
  if (
    errors.length === 0 &&
    !(Array.isArray(ledger['obligations']) && ledger['obligations'].length > 0)
  ) {
    errors.push(
      '目录未生成任何覆盖义务；请先补齐结构化来源 IR 后重试',
    );
  }

  const previousProfile =
    'coverage_profile' in run ? run['coverage_profile'] : null;
  const existing = artifacts[COVERAGE_LEDGER_ARTIFACT];
  let artifact: Obj | null = null;
  if (Object.keys(ledger).length > 0 && errors.length === 0) {
    artifact = _buildCoverageArtifact(
      run,
      ledger,
      existing,
      generatedAt,
      catalogVersion,
    );
  }

  const actions: Obj[] = [
    {
      action: 'set_coverage_profile',
      from: previousProfile ?? null,
      to: COVERAGE_PROFILE,
    },
  ];
  let pendingIds: string[] = [];
  if (artifact !== null) {
    const obligations = Array.isArray(ledger['obligations'])
      ? ledger['obligations']
      : [];
    pendingIds = obligations
      .filter(
        (obligation) => isDict(obligation) && obligation['status'] === 'pending',
      )
      .map((obligation) => String(obligation['obligation_id']))
      .sort();
    actions.push({
      action: 'write_ledger',
      path: `artifacts/${COVERAGE_LEDGER_FILE}`,
      written: Boolean(apply),
      summary: emptyObject(ledger['summary']),
      pending: pendingIds,
      exclusions: Array.isArray(ledger['exclusions']) ? ledger['exclusions'] : [],
    });
  }
  if (pyTruthy(ledger['exclusions'])) {
    actions.push({
      action: 'record_deprecated_exclusions',
      count: (ledger['exclusions'] as unknown[]).length,
      written: Boolean(apply),
    });
  }

  if (apply && errors.length === 0 && artifact !== null) {
    writeJsonAtomic(
      join(runDir, 'artifacts', COVERAGE_LEDGER_FILE),
      artifact,
    );
    run['coverage_profile'] = COVERAGE_PROFILE;
    const existingMigrations = Array.isArray(run['migrations'])
      ? run['migrations']
      : [];
    const migrations = existingMigrations.filter(
      (entry) =>
        !(
          isDict(entry) && entry['name'] === COVERAGE_MIGRATION_NAME
        ),
    );
    migrations.push({
      name: COVERAGE_MIGRATION_NAME,
      applied_at: utcNow(),
    });
    run['migrations'] = migrations;
    run['updated_at'] = utcNow();
    writeJsonAtomic(runPath, run);
  }

  return {
    status: errors.length === 0 ? 'pass' : 'fail',
    applied: Boolean(apply && errors.length === 0),
    migration: COVERAGE_MIGRATION_NAME,
    coverage_profile: COVERAGE_PROFILE,
    previous_profile: previousProfile ?? null,
    actions,
    summary: emptyObject(ledger['summary']),
    pending: pendingIds,
    exclusions: Array.isArray(ledger['exclusions']) ? ledger['exclusions'] : [],
    errors,
  };
}

/** 把旧运行迁到 ``obligation-v1`` 覆盖 profile。默认 dry-run。 */
export function migrate_coverage_profile(runDir: string, apply = false): Obj {
  const resolvedRunDir = resolve(runDir);
  if (apply) {
    return runLock(resolvedRunDir, () =>
      _coverageMigrationLocked(resolvedRunDir, true),
    );
  }
  return _coverageMigrationLocked(resolvedRunDir, false);
}

export const migrateRun = migrate_run;
export const verifyRun = verify_run;
export const migrateCoverageProfile = migrate_coverage_profile;

/* ------------------------------------------------------------------ */
/* 独立入口（等价 Python 的 main / __main__）                            */
/* ------------------------------------------------------------------ */

const MIGRATE_PROG = 'node --import tsx tools/atd/migrate.ts';
const TOP_USAGE = `usage: ${MIGRATE_PROG} [-h] {coverage-profile} ...\n`;
const SUB_USAGE =
  `usage: ${MIGRATE_PROG} coverage-profile [-h] --run-dir RUN_DIR\n` +
  '                                                     [--apply]\n';

/**
 * 命令行入口，等价于 Python 版的 `python3 -m tools.atd.migrate`。
 *
 * 目前只有 `coverage-profile` 子命令：默认 dry-run，`--apply` 写入台账与
 * `run.json`。stdout 为 `json.dumps(..., ensure_ascii=False, indent=2)` 形式，
 * 退出码 0 表示 pass、1 表示 fail、2 表示参数错误。
 */
export function main(argv: string[] = process.argv.slice(2)): number {
  if (argv.length === 0) {
    process.stderr.write(
      TOP_USAGE +
        `${MIGRATE_PROG}: error: the following arguments are required: command\n`,
    );
    return 2;
  }

  const command = argv[0];
  if (command === '-h' || command === '--help') {
    process.stdout.write(
      `${TOP_USAGE}\n把旧运行迁移到覆盖义务 profile\n`,
    );
    return 0;
  }
  if (command !== 'coverage-profile') {
    process.stderr.write(
      TOP_USAGE +
        `${MIGRATE_PROG}: error: argument command: invalid choice: ` +
        `'${command}' (choose from coverage-profile)\n`,
    );
    return 2;
  }

  let runDir: string | null = null;
  let apply = false;
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '-h' || argument === '--help') {
      process.stdout.write(
        `${SUB_USAGE}\n把旧运行迁移到覆盖义务 profile\n`,
      );
      return 0;
    }
    if (argument === '--apply') {
      apply = true;
      continue;
    }
    if (argument === '--run-dir') {
      if (index + 1 >= argv.length) {
        process.stderr.write(
          SUB_USAGE +
            `${MIGRATE_PROG} coverage-profile: error: argument --run-dir: ` +
            'expected one argument\n',
        );
        return 2;
      }
      runDir = argv[index + 1];
      index += 1;
      continue;
    }
    if (argument.startsWith('--run-dir=')) {
      runDir = argument.slice('--run-dir='.length);
      continue;
    }
    process.stderr.write(
      TOP_USAGE +
        `${MIGRATE_PROG}: error: unrecognized arguments: ${argument}\n`,
    );
    return 2;
  }

  if (runDir === null) {
    process.stderr.write(
      SUB_USAGE +
        `${MIGRATE_PROG} coverage-profile: error: the following arguments ` +
        'are required: --run-dir\n',
    );
    return 2;
  }

  const result = migrate_coverage_profile(runDir, apply);
  process.stdout.write(pyJsonDumps(result, { indent: 2 }) + '\n');
  return result['status'] === 'pass' ? 0 : 1;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (
  invokedPath &&
  invokedPath === fileURLToPath(import.meta.url) &&
  // 避免被打包进 cli.js 后，statically imported 时误触发独立入口。
  /[\\/]migrate\.(?:ts|js|mjs|cjs)$/.test(invokedPath)
) {
  process.exitCode = main();
}
