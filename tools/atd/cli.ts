/** ATD 确定性工具平面的命令行接口（TypeScript 版，对照 cli.py 迁移）。 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadRunArtifacts } from './artifacts.js';
import { appendEvent } from './audit.js';
import {
  sealAutomationBaseline,
  verifyAutomationBaseline,
} from './automation_baseline.js';
import { buildAutomationChangeSet } from './automation_change.js';
import {
  automationChangeGateInputHash,
  checkAutomationChangeGate,
} from './automation_change_gate.js';
import type { AutomationChangeGate } from './automation_change_gate.js';
import { approveAutomationArtifacts } from './automation_approval.js';
import { publishAutomationCode } from './automation_publish.js';
import { buildAutomationCoverage } from './automation_coverage.js';
import { deriveAutomationDesign, checkAutomationDesignGate } from './automation_design.js';
import { planIncrementalAutomation } from './automation_incremental.js';
import { planAutomation } from './automation_plan.js';
import {
  ensureAutomationProfile,
  readAutomationProfile,
  setAutomationProfile,
} from './automation_profile.js';
import {
  automationReviewInputHash,
  checkAutomationReviewGate,
} from './automation_review.js';
import { checkAutomationPublishGate } from './automation_publish_gate.js';
import {
  scaffoldAutomation,
  scaffoldIncrementalAutomation,
} from './automation_scaffold.js';
import { compareBaselines, publishBaseline } from './baseline.js';
import { buildRunCard, loadConsoleInfo, renderRunCard } from './card.js';
import { exportCases } from './case_export.js';
import { importCases } from './case_import.js';
import {
  createCaseSetManifest,
  validateCaseSetManifest,
  type CaseSetSourceFormat,
} from './case_set_manifest.js';
import { buildChangePlan } from './change_plan.js';
import { buildChangeSet, buildChangeSetFromCases } from './change_set.js';
import { syncAutomationCode } from './code_sync.js';
import { checkAutomationCodeGate, validateCode } from './code_validate.js';
import {
  canonicalJson,
  loadJson,
  pyJsonDumps,
  repoRoot,
  sha256File,
  sha256Text,
  utcNow,
  ValueError,
  writeJsonAtomic,
  writeTextAtomic,
} from './common.js';
import {
  _dicts,
  buildLedger,
  collectExclusions,
  coverage_family_diagnostics,
  deriveObligations,
  isDict,
  loadCatalog as loadCoverageCatalog,
  loadCoverageContext,
  mergeReviewerObligations,
  mergeRiskObligations,
  pyOr,
  pyRepr,
  pyStr,
  pyTruthy,
  sanitizeReviewInput,
  scope_exclusions,
  sourceArtifactHashes,
} from './coverage.js';
import {
  DecisionError,
  answerDecision,
  askDecision,
  cancelDecision,
  consumeDecision,
  getDecision,
  listDecisions,
  type DecisionKind,
  type DecisionOption,
  type DecisionStatus,
} from './decisions.js';
import { buildDocumentDiffIr } from './doc_diff.js';
import { buildDocumentIr, buildInterfaceIr, extractText } from './documents.js';
import { importEnvironmentProfile } from './environment_profile.js';
import { validateEnvelope } from './envelope.js';
import type { AgentEnvelope } from './envelope.js';
import { evaluate_run } from './evaluate.js';
import { MockExecutionAdapter } from './execution_mock.js';
import { preflightExecution } from './execution_preflight.js';
import { PytestLocalAdapter } from './execution_pytest.js';
import { checkExecutionGate, recordExecution } from './execution_record.js';
import type {
  ExecutionAdapter,
  ExecutionCaseResult,
  ExecutionPlanItem,
  RawExecutionResult,
} from './execution_types.js';
import { EVENT_KINDS, emitEvent } from './events.js';
import { analyzeExecutionFlakes } from './flake.js';
import { checkGate } from './gate.js';
import { waitForDecisions, waitForEvent, waitForGate } from './wait.js';
import {
  ReviewError,
  cancelReview,
  checkReview,
  checkReviewForPhase,
  getReview,
  listReviews,
  markReviewItem,
  openReview,
  reopenReview,
  submitReview,
  unmarkReviewItem,
} from './hitl.js';
import {
  HITL_STAGES,
  loadWorkspaceHitl,
  saveWorkspaceHitl,
  type HitlConfig,
  type HitlStage,
} from './hitl_config.js';
import { buildImpactIr } from './impact.js';
import { mergeIncrementalCases } from './incremental_merge.js';
import { initRun, setAssuranceScope } from './init_run.js';
import type { InitRunOptions, RunAssuranceScope } from './init_run.js';
import { scaffoldKeyword, verifyKeyword } from './keyword_registry.js';
import {
  LEDGER_KEY_ENV,
  recoverLifecycle,
  sealArtifact,
  STATUSES,
  transitionArtifactInRun,
  verifyLifecycle,
} from './lifecycle.js';
import { mapLegacyCases } from './legacy_map.js';
import { LockTimeout, runLock } from './locking.js';
import { compute_design_metrics } from './metrics.js';
import { merge_case_irs, merge_test_point_irs } from './merge.js';
import {
  buildMethodSelection,
  loadCatalog as loadMethodsCatalog,
} from './methods.js';
import { migrate_run } from './migrate.js';
import { validateModelOutput } from './model_output.js';
import { buildModulePlan, groupTestPoints } from './modules.js';
import { updateModule } from './progress.js';
import { loadPatterns, patternsFromEnv, redactText } from './redaction.js';
import { reduceStage } from './reducer.js';
import { render_document } from './render.js';
import { render_automation_document } from './render_automation.js';
import { verifyUnaffected } from './regression.js';
import {
  checkRuleCompliance,
  loadRuleLayersMulti,
  resolveRuleConflicts,
  SCOPES,
  selectRulesLayered,
  validateRules,
} from './rules.js';
import { completeRun, recordGate, updatePhase } from './run_state.js';
import { buildPlan, loadDag } from './scheduler.js';
import { allowedRoots, checkPath, enforceArgs } from './security.js';
import { partitionObligations, partitionTestPoints } from './shards.js';
import { buildRunSignals, buildRunStatus } from './status.js';
import {
  claimTask,
  completeTask,
  enqueueTask,
  failTask,
  listTasks,
} from './task_queue.js';
import { build_traceability } from './traceability.js';
import { buildTimingReport } from './timing.js';
import { schemaForArtifact, validateArtifact } from './validate.js';
import { collect_waivers, create_waiver, verify_waiver } from './waiver.js';
import { planWorkflow } from './workflow_router.js';

type Obj = Record<string, any>;
type Args = Record<string, any>;

export const ROOT = repoRoot();
export const SCHEMAS_DIR = join(ROOT, 'schemas');

const ANCILLARY_WITHOUT_TYPE = new Set([
  'module-groups.json',
  'module-plan.json',
  'module-progress.json',
  'change-plan.json',
  'assembly-narrative.json',
]);

const GATE_PHASES: Record<string, string> = {
  G1: 'A1',
  G2: 'A3',
  G3: 'A5',
  G4: 'A8',
  G5: 'A9',
  'C-G4': 'C6',
};

function errText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 运行锁超时的统一输出：--json 时写结构化错误，否则写 stderr。 */
function lockedResult(runDir: string, json: boolean): number {
  const message = `等待运行锁超时：${runDir}`;
  if (json) {
    console.log(pyJsonDumps({ ok: false, error: 'locked', message }, { indent: 2 }));
  } else {
    console.error(`locked：${message}`);
  }
  return 1;
}

function getOr<T>(record: Obj, key: string, fallback: T): any | T {
  return key in record ? record[key] : fallback;
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** 等价 `sorted(dir.glob("*.json"))`。 */
function jsonFiles(dir: string): string[] {
  if (!isDirectory(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => join(dir, name));
}

/** Python `json.dumps(..., ensure_ascii=False, sort_keys=True)`。 */
function pySortedJson(value: unknown): string {
  return pyJsonDumps(value, { sortKeys: true });
}

function pct(value: unknown): string {
  return `${(Number(value) * 100).toFixed(1)}%`;
}

function expandUser(value: string): string {
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return resolve(homedir(), value.slice(2));
  }
  return value;
}

function _load_artifacts(runDir: string): Record<string, Record<string, unknown>> {
  return loadRunArtifacts(runDir);
}

/** 覆盖义务只从来源 IR 生成，不复用旧的覆盖台账/处置/豁免产物。 */
function _coverage_source_artifacts(artifacts: Obj): Obj {
  const evidenceTypes = new Set(['test_point_ir', 'test_case_ir']);
  const result: Obj = {};
  for (const [key, value] of Object.entries(artifacts)) {
    if (key.startsWith('coverage_') || key.startsWith('review')) continue;
    if (evidenceTypes.has(key)) continue;
    result[key] = value;
  }
  return result;
}

function _build_coverage_artifact(
  run: Obj,
  ledger: Obj,
  existing: unknown,
  generatedAt: string,
): Obj {
  const envelope: Obj = isDict(existing) ? existing : {};
  const runId = pyStr(pyOr(run['run_id'], 'RUN'));
  const artifact: Obj = { ...(isDict(ledger) ? ledger : {}) };
  artifact['artifact_id'] = pyOr(envelope['artifact_id'], `COB-IR-${runId}`);
  artifact['artifact_type'] = 'coverage_obligation_ir';
  artifact['schema_version'] = '1.0';
  artifact['project_id'] = pyStr(pyOr(run['project_id'], 'UNKNOWN'));
  artifact['task_id'] = pyStr(pyOr(run['task_id'], runId));
  artifact['source_refs'] = pyOr(envelope['source_refs'], [
    {
      document: 'coverage-catalog',
      version: pyStr(pyOr(ledger['catalog_version'], 'unknown')),
    },
  ]);
  artifact['created_by'] = pyOr(envelope['created_by'], 'atd-tool-plane');
  artifact['created_at'] = pyOr(envelope['created_at'], generatedAt);
  artifact['version'] = pyOr(envelope['version'], 1);
  artifact['status'] = pyOr(envelope['status'], 'draft');
  artifact['quality_status'] = pyOr(envelope['quality_status'], 'pending');
  artifact['lineage'] = pyOr(envelope['lineage'], []);
  artifact['supersedes'] = pyOr(envelope['supersedes'], null);
  sealArtifact(artifact);
  return artifact;
}

function _cmd_derive_obligations(args: Args): number {
  const runDir = String(args.run_dir);
  const artifacts = _load_artifacts(runDir);
  const sourceArtifacts = _coverage_source_artifacts(artifacts);
  const catalogPath = args.catalog
    ? String(args.catalog)
    : join(ROOT, 'coverage', 'catalog.yaml');
  let catalog: Obj;
  try {
    catalog = loadCoverageCatalog(catalogPath);
  } catch (error) {
    console.error(`derive-obligations：${errText(error)}`);
    return 1;
  }

  const obligations = deriveObligations(sourceArtifacts, catalog);
  const generatedAt = _run_created_at(runDir);
  const ledger = buildLedger(obligations, sourceArtifacts, {
    catalog_version: pyStr(pyOr(catalog['catalog_version'], 'unknown')),
    generated_at: generatedAt,
    exclusions: collectExclusions(sourceArtifacts),
  });
  const diagnostics = coverage_family_diagnostics(sourceArtifacts, catalog, obligations);
  if (diagnostics.length > 0) ledger['diagnostics'] = diagnostics;
  const existing = artifacts['coverage_obligation_ir'];
  const artifact = _build_coverage_artifact(
    _load_run_json(runDir),
    ledger,
    existing,
    generatedAt,
  );
  const output = args.out
    ? String(args.out)
    : join(runDir, 'artifacts', 'coverage-obligation-ir.json');
  writeJsonAtomic(output, artifact);
  console.log(pyJsonDumps(artifact['summary'], { indent: 2 }));
  return 0;
}

/** 变更流水线的覆盖义务重验证：必要时从基线引入台账，然后重新调和。 */
function _cmd_revalidate_coverage(args: Args): number {
  const runDir = String(args.run_dir);
  const artifacts = _load_artifacts(runDir);
  if (!isDict(artifacts['coverage_obligation_ir'])) {
    const baselineDir = args.baseline_dir ? String(args.baseline_dir) : null;
    const source =
      baselineDir !== null
        ? join(baselineDir, 'artifacts', 'coverage-obligation-ir.json')
        : null;
    if (source !== null && isFile(source)) {
      const data = loadJson(source);
      writeJsonAtomic(
        join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
        data,
      );
      console.error(`已从基线引入覆盖义务台账：${source}`);
    } else {
      console.error(
        'revalidate-coverage：变更运行没有覆盖义务台账，' +
          '且基线未提供 coverage-obligation-ir.json',
      );
      return 1;
    }
  }
  return _cmd_check_coverage({
    run_dir: runDir,
    json: pyOr(args.json, false),
    catalog: null,
    allow_uncovered: pyOr(args.allow_uncovered, false),
    out: args.out,
  });
}

function _cmd_merge_risk_obligations(args: Args): number {
  const runDir = String(args.run_dir);
  const artifacts = _load_artifacts(runDir);
  const existing = artifacts['coverage_obligation_ir'];
  if (!isDict(existing)) {
    console.error(
      'merge-risk-obligations：未找到覆盖义务台账；请先运行 derive-obligations',
    );
    return 1;
  }
  const catalogPath = args.catalog
    ? String(args.catalog)
    : join(ROOT, 'coverage', 'catalog.yaml');
  let catalog: Obj;
  try {
    catalog = loadCoverageCatalog(catalogPath);
  } catch (error) {
    console.error(`merge-risk-obligations：${errText(error)}`);
    return 1;
  }

  const [merged, stats] = mergeRiskObligations(existing, artifacts, catalog);
  const artifact = _build_coverage_artifact(
    _load_run_json(runDir),
    merged,
    existing,
    _run_created_at(runDir),
  );
  writeJsonAtomic(
    join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
    artifact,
  );
  appendEvent(runDir, {
    event: 'risk_obligations_merged',
    phase: 'A7.5',
    added: stats['added'],
    raised: (stats['raised'] as unknown[]).length,
    total: stats['total'],
  });
  console.log(
    pyJsonDumps(
      {
        added: stats['added'],
        raised: stats['raised'],
        total: stats['total'],
        summary: pyOr(artifact['summary'], {}),
      },
      { indent: 2 },
    ),
  );
  return 0;
}

function _cmd_check_coverage(args: Args): number {
  const runDir = String(args.run_dir);
  const artifacts = _load_artifacts(runDir);
  const existing = artifacts['coverage_obligation_ir'];
  if (!isDict(existing)) {
    console.error('check-coverage：未找到覆盖义务台账；请先运行 derive-obligations');
    return 1;
  }

  // 豁免必须在工具平面验签后应用；缺少密钥时 fail closed。
  const key = process.env[LEDGER_KEY_ENV];
  const rawWaivers = collect_waivers(artifacts);
  if (rawWaivers.length > 0 && !key) {
    console.error(
      `check-coverage：存在豁免但未设置 ${LEDGER_KEY_ENV}，无法验证签名`,
    );
    return 1;
  }
  const verifiedWaivers: Obj[] = [];
  for (let index = 0; index < rawWaivers.length; index += 1) {
    const row = rawWaivers[index];
    const label = pyStr(
      pyOr(
        row['waiver_id'],
        pyOr(row['obligation_id'], `<waiver-${index}>`),
      ),
    );
    const errors = verify_waiver(row, existing, { key });
    if (errors.length > 0) {
      console.error(
        `check-coverage：${label} 豁免校验失败：` + errors.join('；'),
      );
      return 1;
    }
    verifiedWaivers.push(row);
  }

  let sourceArtifacts = _coverage_source_artifacts(artifacts);
  const recorded = existing['source_artifact_hashes'];
  if (isDict(recorded) && Object.keys(recorded).length > 0) {
    const filtered: Obj = {};
    for (const [sourceKey, value] of Object.entries(sourceArtifacts)) {
      if (sourceKey in recorded) filtered[sourceKey] = value;
    }
    sourceArtifacts = filtered;
  }
  const sourceHashes = sourceArtifactHashes(sourceArtifacts);
  const context = loadCoverageContext(artifacts, {
    verified_waivers: verifiedWaivers,
    source_hashes: sourceHashes,
  });
  // 族级诊断必须基于合并后的台账重算：评审员可能已经补上该族的独立义务。
  try {
    const catalog = loadCoverageCatalog(join(ROOT, 'coverage', 'catalog.yaml'));
    const diagnostics = coverage_family_diagnostics(
      sourceArtifacts,
      catalog,
      _dicts((context['ledger'] as Obj)['obligations']),
    );
    const ledger = context['ledger'] as Obj;
    if (diagnostics.length > 0) ledger['diagnostics'] = diagnostics;
    else delete ledger['diagnostics'];
  } catch {
    // 诊断是附加信息，失败不应阻断覆盖计算。
  }
  const run = _load_run_json(runDir);
  const generatedAt = _run_created_at(runDir);
  const artifact = _build_coverage_artifact(
    run,
    context['ledger'] as Obj,
    existing,
    generatedAt,
  );
  writeJsonAtomic(
    join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
    artifact,
  );

  // 持久化覆盖指标产物：独立评审子代理只有 Read/Write，无法运行 CLI
  // 读取 stdout，因此把 metrics 落盘为可引用的真实产物。
  const traceability = build_traceability(artifacts);
  const designMetrics = compute_design_metrics(artifacts, traceability);
  const traceRequirementCoverage = (traceability['coverage'] as Obj)[
    'requirements'
  ] as Obj;
  const runId = pyStr(pyOr(run['run_id'], 'RUN'));
  const ledgerArtifactId = artifact['artifact_id'];
  const ledgerContentHash = artifact['content_hash'];
  // 经过 JSON 往返去掉 Python float 标记：写盘后重新读回时标记不存在，
  // 若保留标记会导致 content_hash 无法在 round-trip 后复验。
  const plainSummary = JSON.parse(
    JSON.stringify(artifact['summary'] ?? {}),
  ) as Obj;
  const plainMetrics = JSON.parse(
    JSON.stringify(context['metrics'] ?? {}),
  ) as Obj;
  const metricsArtifact: Obj = {
    artifact_id: `COV-METRICS-${runId}`,
    artifact_type: 'coverage_metrics',
    schema_version: '1.0',
    project_id: pyStr(pyOr(run['project_id'], 'UNKNOWN')),
    task_id: pyStr(pyOr(run['task_id'], runId)),
    source_refs: [
      {
        artifact: 'coverage-obligation-ir.json',
        artifact_id: ledgerArtifactId,
        content_hash: ledgerContentHash,
      },
    ],
    created_by: 'atd-tool-plane',
    created_at: generatedAt,
    version: 1,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    generated_at: generatedAt,
    ledger_artifact_id: ledgerArtifactId,
    ledger_content_hash: ledgerContentHash,
    summary: plainSummary,
    metrics: {
      ...plainMetrics,
      requirement_coverage: designMetrics['requirement_coverage'],
      covered_requirements: traceRequirementCoverage['covered'],
      total_requirements: traceRequirementCoverage['total'],
      acceptance_criteria_coverage:
        designMetrics['acceptance_criteria_coverage'],
    },
    gaps: context['gaps'],
  };
  sealArtifact(metricsArtifact);
  const metricsOutput = args.out
    ? String(args.out)
    : join(runDir, 'artifacts', 'coverage-metrics.json');
  writeJsonAtomic(metricsOutput, metricsArtifact);

  const summary = artifact['summary'] as Obj;
  const metrics = metricsArtifact['metrics'] as Obj;
  if (args.json) {
    console.log(
      pyJsonDumps(
        {
          summary,
          metrics,
          gaps: context['gaps'],
        },
        { indent: 2 },
      ),
    );
  } else {
    console.log(
      '覆盖义务：' +
        `总数 ${summary['total']}，` +
        `已覆盖 ${summary['covered']}，` +
        `点级覆盖 ${summary['point_covered']}，` +
        `待确认 ${summary['pending']}，` +
        `N/A ${summary['not_applicable']}，` +
        `豁免 ${summary['waived']}，` +
        `未覆盖 ${summary['uncovered']}，` +
        `失效 ${summary['stale']}`,
    );
    console.log(
      '覆盖指标：' +
        `L2 点级 ${pct(metrics['point_obligation_coverage'])}，` +
        `用例证据 ${pct(metrics['obligation_evidence_coverage'])}，` +
        '处置完整度 ' +
        `${pct(metrics['obligation_disposition_completeness'])}，` +
        `L3 风险加权 ${pct(metrics['risk_coverage_weighted'])}，` +
        `L4 组合 ${pct(metrics['tuple_coverage'])}`,
    );
    console.log(`覆盖缺口：${(context['gaps'] as unknown[]).length} 条`);
  }

  let blocking = Number(pyOr(summary['stale'], 0));
  if (!pyTruthy(args.allow_uncovered)) {
    blocking += Number(pyOr(summary['uncovered'], 0));
  } else if (blocking) {
    console.error(
      `check-coverage：预设计模式（--allow-uncovered）下 ` +
        `${pyOr(summary['uncovered'], 0)} 条未覆盖义务按预期保留`,
    );
  }
  return blocking ? 1 : 0;
}

/** 归一化 approve-waiver 输入：单条请求或 requests/waivers 列表。 */
function _waiver_requests(data: unknown): Obj[] {
  if (Array.isArray(data)) return data.filter(isDict) as Obj[];
  if (!isDict(data)) {
    throw new ValueError('豁免输入必须是对象或对象列表');
  }
  for (const key of ['requests', 'waivers']) {
    const value = data[key];
    if (Array.isArray(value)) return value.filter(isDict) as Obj[];
  }
  if (isDict(data['waiver'])) return [data['waiver'] as Obj];
  if (pyTruthy(data['obligation_id'])) return [data];
  throw new ValueError('豁免输入缺少 obligation_id 或 requests/waivers 列表');
}

function _cmd_approve_waiver(args: Args): number {
  const runDir = String(args.run_dir);
  // 密钥只能来自操作员进程环境；代理环境不得注入，也不接受任何代理参数。
  const key = process.env[LEDGER_KEY_ENV];
  if (!key) {
    console.error(
      `approve-waiver：未设置 ${LEDGER_KEY_ENV}，拒绝在代理环境生成豁免`,
    );
    return 1;
  }

  const artifacts = _load_artifacts(runDir);
  const ledger = artifacts['coverage_obligation_ir'];
  if (!isDict(ledger)) {
    console.error('approve-waiver：未找到覆盖义务台账；请先运行 derive-obligations');
    return 1;
  }
  let requests: Obj[];
  try {
    requests = _waiver_requests(loadJson(String(args.input)));
  } catch (error) {
    console.error(`approve-waiver：${errText(error)}`);
    return 1;
  }

  const now = utcNow();
  let waivers: Obj[];
  try {
    waivers = requests.map((request) =>
      create_waiver(request, ledger, { key, now }),
    );
  } catch (error) {
    console.error(`approve-waiver：${errText(error)}`);
    return 1;
  }
  if (waivers.length === 0) {
    console.error('approve-waiver：输入不含任何豁免请求');
    return 1;
  }

  const run = _load_run_json(runDir);
  const runId = pyStr(pyOr(run['run_id'], 'RUN'));
  const operator =
    args.operator !== undefined
      ? String(args.operator)
      : process.env.USER || process.env.USERNAME || 'operator';

  const existingArtifact = artifacts['coverage_waiver'];
  const existingWaivers: Obj[] = isDict(existingArtifact)
    ? ((existingArtifact['waivers'] as unknown[]) ?? []).filter(
        (row): row is Obj => isDict(row) && Boolean(row['waiver_id']),
      )
    : [];
  const newIds = waivers.map((waiver) => waiver['waiver_id']);
  if (new Set(newIds).size !== newIds.length) {
    console.error('approve-waiver：请求中存在重复 waiver_id');
    return 1;
  }
  const existingIds = new Set(existingWaivers.map((row) => row['waiver_id']));
  const duplicates = [...new Set(newIds)]
    .filter((id) => existingIds.has(id))
    .sort();
  if (duplicates.length > 0) {
    console.error(
      `approve-waiver：waiver_id 已存在，拒绝覆盖：${pyRepr(duplicates)}`,
    );
    return 1;
  }
  const combined = [...existingWaivers, ...waivers];
  let previousVersion = 0;
  if (isDict(existingArtifact)) {
    const candidate = existingArtifact['version'];
    if (typeof candidate === 'number' && Number.isInteger(candidate)) {
      previousVersion = candidate;
    }
  }

  const artifact: Obj = isDict(existingArtifact) ? { ...existingArtifact } : {};
  artifact['artifact_id'] = pyOr(artifact['artifact_id'], `COV-WVR-${runId}`);
  artifact['artifact_type'] = 'coverage_waiver';
  artifact['schema_version'] = '1.0';
  artifact['project_id'] = pyStr(pyOr(run['project_id'], 'UNKNOWN'));
  artifact['task_id'] = pyStr(pyOr(run['task_id'], runId));
  artifact['source_refs'] = [
    {
      document: 'coverage-waiver',
      waiver_ids: combined.map((waiver) => waiver['waiver_id']),
    },
  ];
  artifact['created_by'] = pyOr(artifact['created_by'], operator);
  artifact['created_at'] = pyOr(artifact['created_at'], now);
  artifact['version'] = Math.max(previousVersion, 0) + 1;
  artifact['status'] = pyOr(artifact['status'], 'draft');
  artifact['quality_status'] = pyOr(artifact['quality_status'], 'pending');
  artifact['lineage'] = pyOr(artifact['lineage'], []);
  artifact['supersedes'] = pyOr(artifact['supersedes'], null);
  artifact['waivers'] = combined;
  sealArtifact(artifact);
  const output = args.out
    ? String(args.out)
    : join(runDir, 'artifacts', 'coverage-waiver.json');
  writeJsonAtomic(output, artifact);
  appendEvent(runDir, {
    event: 'waiver_approved',
    phase: 'operator',
    waiver_ids: newIds,
    operator,
    // v1 只以 OS 用户 + HMAC key ID 标识批准人；不接角色注册表。
    identity_enforcement: 'os_user_and_key_only',
    role_registry_enforced: false,
  });
  console.log(pyJsonDumps({ waivers: newIds, total: combined.length }));
  return 0;
}

function _cmd_review_obligations(args: Args): number {
  const runDir = String(args.run_dir);
  const artifacts = _load_artifacts(runDir);
  const ledger = artifacts['coverage_obligation_ir'];
  if (!isDict(ledger)) {
    console.error(
      'review-obligations：未找到覆盖义务台账；请先运行 derive-obligations',
    );
    return 1;
  }
  let reviewObligations: Obj;
  try {
    reviewObligations = loadJson(String(args.input));
  } catch (error) {
    console.error(`review-obligations：${errText(error)}`);
    return 1;
  }
  if (!Array.isArray(reviewObligations['obligations'])) {
    console.error('review-obligations：输入缺少 obligations 列表');
    return 1;
  }

  const before = new Set<string>();
  for (const row of (ledger['obligations'] as unknown[]) ?? []) {
    if (isDict(row) && pyTruthy(row['obligation_id'])) {
      before.add(pyStr(row['obligation_id']));
    }
  }
  // 从模型产物收集实体别名（ENTITY-* -> 人类可读名称），供 data 族合并。
  const entityAliases: Record<string, string> = {};
  const collectEntityAliases = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) collectEntityAliases(item);
      return;
    }
    if (!isDict(value)) return;
    const id = value['id'];
    const name = value['name'];
    if (typeof id === 'string' && id && typeof name === 'string' && name) {
      entityAliases[id] = name;
    }
    for (const item of Object.values(value)) collectEntityAliases(item);
  };
  collectEntityAliases(artifacts['test_model_ir']);
  collectEntityAliases(artifacts['requirement_ir']);
  let mergeStats: any = null;
  const merged = mergeReviewerObligations(ledger, reviewObligations, {
    entityAliases,
    scopeExclusions: scope_exclusions(artifacts),
    onResult: (stats: any) => {
      mergeStats = stats;
    },
  });
  const after = new Set<string>();
  for (const row of (merged['obligations'] as unknown[]) ?? []) {
    if (isDict(row) && pyTruthy(row['obligation_id'])) {
      after.add(pyStr(row['obligation_id']));
    }
  }
  const added = mergeStats ? Number(mergeStats.added) : after.size - before.size;
  const mergedCount = mergeStats ? Number(mergeStats.merged) : 0;
  const conflictCount = mergeStats ? Number(mergeStats.conflicts) : 0;
  sealArtifact(merged);
  writeJsonAtomic(
    join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
    merged,
  );
  const run = _load_run_json(runDir);
  const mergedAt = utcNow();
  const reviewArtifact: Obj = { ...reviewObligations };
  reviewArtifact['artifact_id'] = pyOr(
    reviewArtifact['artifact_id'],
    `REV-OBL-${pyOr(run['run_id'], 'RUN')}`,
  );
  reviewArtifact['artifact_type'] = 'review_obligations';
  reviewArtifact['schema_version'] = pyOr(
    reviewArtifact['schema_version'],
    '1.0',
  );
  reviewArtifact['project_id'] = pyOr(
    reviewArtifact['project_id'],
    pyStr(pyOr(run['project_id'], 'UNKNOWN')),
  );
  reviewArtifact['task_id'] = pyOr(
    reviewArtifact['task_id'],
    pyStr(pyOr(run['task_id'], pyOr(run['run_id'], 'UNKNOWN'))),
  );
  reviewArtifact['source_refs'] = pyOr(reviewArtifact['source_refs'], [
    { document: 'review-obligations' },
  ]);
  reviewArtifact['created_by'] = pyOr(
    reviewArtifact['created_by'],
    'independent-reviewer',
  );
  reviewArtifact['created_at'] = pyOr(
    reviewArtifact['created_at'],
    pyStr(pyOr(run['created_at'], mergedAt)),
  );
  reviewArtifact['version'] = pyOr(reviewArtifact['version'], 1);
  reviewArtifact['status'] = pyOr(reviewArtifact['status'], 'draft');
  reviewArtifact['quality_status'] = pyOr(
    reviewArtifact['quality_status'],
    'pending',
  );
  reviewArtifact['lineage'] = pyOr(reviewArtifact['lineage'], []);
  reviewArtifact['supersedes'] = pyOr(reviewArtifact['supersedes'], null);
  reviewArtifact['merged_at'] = mergedAt;
  reviewArtifact['merge_audit'] = 'review_obligations_merged';
  reviewArtifact['merged_obligation_count'] = after.size;
  const mergeRows: any[] =
    mergeStats && Array.isArray(mergeStats.rows) ? mergeStats.rows : [];
  const rowInfoByIndex = new Map<number, any>();
  for (const info of mergeRows) {
    if (info && typeof info.index === 'number') rowInfoByIndex.set(info.index, info);
  }
  // gate.ts 按 review-obligations.json 中的 obligation_id 查找台账行，
  // 因此合并后必须把评审员占位 ID 改写为工具平面规范 ID。
  reviewArtifact['obligations'] = (
    reviewObligations['obligations'] as unknown[]
  ).map((row, index) => {
    if (!isDict(row)) return row;
    const info = rowInfoByIndex.get(index);
    if (!info || !pyTruthy(info.obligation_id)) return row;
    const rewritten: Obj = { ...row };
    // 合并结果可能被重复消费：优先保留输入中已有的原始 slug，
    // 避免第二次运行把 canonical ID 回写成 reviewer_obligation_id。
    const preservedReviewerId =
      typeof row['reviewer_obligation_id'] === 'string' && row['reviewer_obligation_id']
        ? row['reviewer_obligation_id']
        : null;
    const inputId =
      typeof row['obligation_id'] === 'string' && row['obligation_id']
        ? row['obligation_id']
        : null;
    if (preservedReviewerId !== null) {
      rewritten['reviewer_obligation_id'] = preservedReviewerId;
    } else if (inputId !== null && inputId !== info.obligation_id) {
      rewritten['reviewer_obligation_id'] = inputId;
    } else {
      // ID 已经是规范 ID 时不再写入冗余的 reviewer_obligation_id。
      delete rewritten['reviewer_obligation_id'];
    }
    rewritten['obligation_id'] = info.obligation_id;
    rewritten['merge_status'] = info.action;
    return rewritten;
  });
  reviewArtifact['merge_stats'] = {
    added,
    merged: mergedCount,
    conflicts: conflictCount,
    skipped: mergeStats ? Number(mergeStats.skipped) : 0,
    potential_duplicates: mergeStats
      ? Number(mergeStats.potential_duplicates)
      : 0,
    id_map:
      mergeStats && isDict(mergeStats.id_map) ? mergeStats.id_map : {},
  };
  reviewArtifact['merge_warnings'] =
    mergeStats && Array.isArray(mergeStats.warnings) ? mergeStats.warnings : [];
  sealArtifact(reviewArtifact);
  writeJsonAtomic(
    join(runDir, 'artifacts', 'review-obligations.json'),
    reviewArtifact,
  );
  const appendedEvent = appendEvent(runDir, {
    event: 'review_obligations_merged',
    phase: 'A5.5',
    reviewer_obligations: (reviewObligations['obligations'] as unknown[]).length,
    added,
    merged: mergedCount,
    conflicts: conflictCount,
    potential_duplicates: mergeStats
      ? Number(mergeStats.potential_duplicates)
      : 0,
    total: after.size,
  });
  console.log(
    pyJsonDumps({
      added,
      merged: mergedCount,
      conflicts: conflictCount,
      potential_duplicates: mergeStats
        ? Number(mergeStats.potential_duplicates)
        : 0,
      total: after.size,
      event: appendedEvent['event'],
    }),
  );
  return 0;
}

function _cmd_sanitize_review_input(args: Args): number {
  const runDir = String(args.run_dir);
  const outputDir = args.out
    ? String(args.out)
    : join(runDir, 'review-input');
  const catalogPath = args.catalog
    ? String(args.catalog)
    : join(ROOT, 'coverage', 'catalog.yaml');
  let manifest: Obj;
  try {
    manifest = sanitizeReviewInput(runDir, outputDir, catalogPath);
  } catch (error) {
    console.error(`sanitize-review-input：${errText(error)}`);
    return 1;
  }

  const run = _load_run_json(runDir);
  const runId = pyStr(pyOr(run['run_id'], 'RUN'));
  const artifact: Obj = {
    artifact_id: `REVIEW-INPUT-${runId}`,
    artifact_type: 'review_input_manifest',
    schema_version: '1.0',
    project_id: pyStr(pyOr(run['project_id'], 'UNKNOWN')),
    task_id: pyStr(pyOr(run['task_id'], runId)),
    source_refs: [{ document: 'review-input', path: outputDir }],
    created_by: 'atd-tool-plane',
    created_at: pyStr(pyOr(run['created_at'], '1970-01-01T00:00:00Z')),
    version: 1,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    ...manifest,
  };
  sealArtifact(artifact);
  writeJsonAtomic(
    join(runDir, 'artifacts', 'review-input-manifest.json'),
    artifact,
  );
  console.log(
    pyJsonDumps({
      files: ((manifest['files'] as unknown[]) ?? []).length,
      excluded: ((manifest['excluded_files'] as unknown[]) ?? []).length,
    }),
  );
  return 0;
}

function _load_run_json(runDir: string): Obj {
  const runPath = join(runDir, 'run.json');
  return existsSync(runPath) ? loadJson(runPath) : {};
}

/** 为门禁/规则读取 run.json；缺失返回 null，损坏返回显式错误。 */
function _load_run_metadata(runDir: string): [Obj | null, string | null] {
  const runPath = join(runDir, 'run.json');
  if (!existsSync(runPath)) {
    return [null, null];
  }
  let data: unknown;
  try {
    data = loadJson(runPath);
  } catch (error) {
    return [null, `run.json：JSON 无效（${errText(error)}）`];
  }
  if (!isDict(data)) {
    // 合法 JSON 但不是对象：拒绝继续评估（fail closed）。
    return [null, 'run.json：顶层必须是对象'];
  }
  return [data, null];
}

/** 加载产物并注入 run.json；run.json 损坏时拒绝继续评估。 */
export function _artifacts_with_run_metadata(
  runDir: string,
): [Obj | null, string | null] {
  const artifacts: Obj = _load_artifacts(runDir);
  const [run, error] = _load_run_metadata(runDir);
  if (error !== null) {
    return [null, error];
  }
  if (run !== null) {
    // 空对象也是“已声明无 profile”，仍需注入以表明 run.json 在场。
    artifacts['run'] = run;
  }
  return [artifacts, null];
}

function _run_created_at(runDir: string): string {
  const createdAt = _load_run_json(runDir)['created_at'];
  if (typeof createdAt === 'string' && createdAt) {
    return createdAt;
  }
  // 固定回退值保证重复生成得到字节稳定的台账与 waiver digest。
  return '1970-01-01T00:00:00Z';
}

function _cmd_init_run(args: Args): number {
  try {
    const automationMode = String(args.automation ?? 'off');
    const assuranceScope: RunAssuranceScope =
      String(args.assurance_scope ?? 'assurance') === 'contract'
        ? 'contract'
        : 'assurance';
    // off/省略时不写 capability_profile；auto/full 才启用 automation。
    const options: InitRunOptions = { assuranceScope };
    if (automationMode !== 'off') {
      options.automation = {
        enabled: true,
        scope:
          args.automation_scope === 'incremental' ? 'incremental' : 'full',
      };
    }
    const runDir = initRun(
      String(args.root),
      String(args.project),
      args.run_id === undefined ? null : String(args.run_id),
      (args.doc as string[]).map((doc) => String(doc)),
      String(args.dag),
      options,
    );
    console.log(runDir);
    return 0;
  } catch (error) {
    console.error(`init-run：${errText(error)}`);
    return 1;
  }
}

function _cmd_set_automation_profile(args: Args): number {
  try {
    const rawEnabled = String(args.enabled);
    if (rawEnabled !== 'true' && rawEnabled !== 'false') {
      throw new ValueError('--enabled 必须是 true 或 false');
    }
    const enabled = rawEnabled === 'true';
    const scenes = Array.isArray(args.scenes)
      ? (args.scenes as unknown[]).map((scene) => String(scene))
      : [];
    const profile = setAutomationProfile(
      String(args.run_dir),
      {
        enabled,
        scope: enabled
          ? args.scope === 'incremental'
            ? 'incremental'
            : 'full'
          : 'off',
        scenes: scenes.length > 0 ? scenes : ['common'],
        execution_adapter: String(args.execution_adapter ?? 'pytest-local'),
        profile_source: 'plan-workflow',
      },
      {
        force: args.force === true,
        forceReason:
          args.reason === undefined ? undefined : String(args.reason),
      },
    );
    console.log(pyJsonDumps(profile, { indent: 2 }));
    return 0;
  } catch (error) {
    console.error(`set-automation-profile：${errText(error)}`);
    return 1;
  }
}

function _cmd_set_assurance_scope(args: Args): number {
  try {
    const scope = setAssuranceScope(
      String(args.run_dir),
      String(args.scope) as RunAssuranceScope,
      {
        force: args.force === true,
        forceReason:
          args.reason === undefined ? undefined : String(args.reason),
      },
    );
    if (args.json) {
      console.log(pyJsonDumps({ assurance_scope: scope }, { indent: 2 }));
    } else {
      console.log(scope);
    }
    return 0;
  } catch (error) {
    console.error(`set-assurance-scope：${errText(error)}`);
    return 1;
  }
}

/** 解析 Run Router 计划所指向的既有 run 目录；不存在则返回 null。 */
function _planTargetRunDir(
  args: Args,
  plan: ReturnType<typeof planWorkflow>,
): string | null {
  const candidates: string[] = [];
  if (args.existing_run !== undefined) {
    candidates.push(resolve(String(args.existing_run)));
  }
  const detected = plan.detected.existing_run;
  if (typeof detected === 'string' && detected !== '') {
    const root = resolve(String(args.root ?? '.atd'));
    candidates.push(
      join(root, 'projects', String(args.project), 'runs', detected),
    );
  }
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'run.json'))) return candidate;
  }
  return null;
}

/**
 * 自动化 step 执行前确保 run 有 enabled profile。
 *
 * - `--automation off` 不写（显式 off 的用户决策不被覆盖）；
 * - 已有 profile（包括 disabled）保持原样；
 * - 仅当计划包含 automation/automation-change step 且目标 run 尚无 profile 时写入。
 */
function _ensurePlanAutomationProfile(
  args: Args,
  plan: ReturnType<typeof planWorkflow>,
): void {
  if (String(args.automation ?? 'auto') === 'off') return;
  const kinds = new Set(plan.steps.map((step) => step.kind));
  let scope: 'full' | 'incremental';
  if (kinds.has('automation-change')) scope = 'incremental';
  else if (kinds.has('automation')) scope = 'full';
  else return;

  const runDir = _planTargetRunDir(args, plan);
  if (runDir === null) return;
  // ensureAutomationProfile 在 runLock 内完成 read-check-write：已有 profile
  //（包括并发写入的显式 disabled / incremental 决策）不会被覆盖。
  // profile 非法时抛 ValueError，按 fail closed 跳过、不静默修正。
  try {
    ensureAutomationProfile(runDir, {
      enabled: true,
      scope,
      profileSource: 'plan-workflow',
    });
  } catch (error) {
    if (error instanceof ValueError) return;
    throw error;
  }
}

function _cmd_plan_workflow(args: Args): number {
  try {
    const docs = Array.isArray(args.doc)
      ? (args.doc as string[]).map((doc) => String(doc))
      : [];
    const plan = planWorkflow({
      projectId: String(args.project),
      docs,
      root: String(args.root),
      baselineDir: args.baseline_dir === undefined ? undefined : String(args.baseline_dir),
      existingRunDir: args.existing_run === undefined ? undefined : String(args.existing_run),
      automation: (args.automation ?? 'auto') as 'off' | 'auto' | 'full',
      intent: (args.intent ?? 'auto') as 'auto' | 'design' | 'change' | 'automation',
    });
    _ensurePlanAutomationProfile(args, plan);
    if (args.out) {
      writeJsonAtomic(String(args.out), plan);
    }
    if (args.json) {
      console.log(pyJsonDumps(plan, { indent: 2 }));
      return 0;
    }
    console.log(`plan: ${String(plan.plan_id)}`);
    console.log(`intent: ${String(plan.intent)}`);
    console.log(
      `steps: ${
        plan.steps.length === 0
          ? '(none)'
          : plan.steps
              .map((step) => `${step.step_id}:${step.kind}${step.enabled ? '' : '(disabled)'}`)
              .join(', ')
      }`,
    );
    console.log(`confirmation.required: ${plan.confirmation.required ? 'true' : 'false'}`);
    if (plan.reason) console.log(`reason: ${plan.reason}`);
    return 0;
  } catch (error) {
    console.error(`plan-workflow：${errText(error)}`);
    return 1;
  }
}

function _cmd_import_cases(args: Args): number {
  try {
    const result = importCases({
      sourceRoot: String(args.source),
      runDir: String(args.run_dir),
      projectId: String(args.project),
      taskId: args.task === undefined ? undefined : String(args.task),
      dryRun: Boolean(args.dry_run),
    });
    const report = result.importReport as Obj;
    if (args.json) {
      console.log(
        pyJsonDumps(
          {
            case_ir: result.caseIrPath,
            import_report: result.importReportPath,
            summary: report['summary'] ?? null,
            unresolved: report['unresolved'] ?? [],
          },
          { indent: 2 },
        ),
      );
    } else {
      console.log(`cases: ${result.caseIrPath}`);
      console.log(`report: ${result.importReportPath}`);
    }
    return 0;
  } catch (error) {
    console.error(`import-cases：${errText(error)}`);
    return 1;
  }
}

function _cmd_export_cases(args: Args): number {
  try {
    const result = exportCases({
      irPath: String(args.ir),
      outDir: String(args.out),
      format: 'yaml',
    });
    console.log(
      pyJsonDumps({ files: result.files, report: result.report }, { indent: 2 }),
    );
    return 0;
  } catch (error) {
    console.error(`export-cases：${errText(error)}`);
    return 1;
  }
}

function _cmd_map_legacy_cases(args: Args): number {
  try {
    const result = mapLegacyCases({
      runDir: String(args.run_dir),
      mappingPath: String(args.mapping),
      apply: Boolean(args.apply),
    });
    const report = result.mappingReport as Obj;
    const summary = (report['summary'] ?? {}) as Obj;
    if (args.json) {
      console.log(
        pyJsonDumps(
          {
            mapping_report: result.mappingReportPath,
            publish_eligible: result.publishEligible,
            applied: result.applied,
            summary,
            cases: report['cases'] ?? [],
          },
          { indent: 2 },
        ),
      );
    } else {
      console.log(`mapping report: ${result.mappingReportPath}`);
      console.log(
        `publish_eligible: ${result.publishEligible ? 'true' : 'false'}`,
      );
      console.log(
        `cases: total=${String(summary['total_cases'])} ` +
          `mapped=${String(summary['mapped'])} ` +
          `partial=${String(summary['partial'])}`,
      );
    }
    return 0;
  } catch (error) {
    console.error(`map-legacy-cases：${errText(error)}`);
    return 1;
  }
}

function _cmd_validate(args: Args): number {
  const errors: string[] = [];
  const targets: Array<[string, string]> = [];

  if (args.artifact) {
    const artifactPath = String(args.artifact);
    let data: Obj;
    try {
      data = loadJson(artifactPath);
    } catch (error) {
      console.error(`${artifactPath}：JSON 无效（${errText(error)}）`);
      return 1;
    }
    let schemaPath: string;
    try {
      schemaPath = args.schema
        ? String(args.schema)
        : schemaForArtifact(pyStr(pyOr(data['artifact_type'], '')), SCHEMAS_DIR);
    } catch (error) {
      console.error(`${artifactPath}：${errText(error)}`);
      return 1;
    }
    targets.push([artifactPath, schemaPath]);
  } else if (args.run_dir) {
    const runDir = String(args.run_dir);
    for (const path of jsonFiles(join(runDir, 'artifacts'))) {
      let data: Obj;
      try {
        data = loadJson(path);
      } catch (error) {
        errors.push(`${path}：JSON 无效（${errText(error)}）`);
        continue;
      }
      const artifactType = data['artifact_type'];
      if (!artifactType) {
        if (ANCILLARY_WITHOUT_TYPE.has(basename(path))) continue;
        errors.push(`${path}：缺少 artifact_type`);
        continue;
      }
      let schemaPath: string;
      try {
        schemaPath = schemaForArtifact(pyStr(artifactType), SCHEMAS_DIR);
      } catch (error) {
        errors.push(`${path}：${errText(error)}`);
        continue;
      }
      targets.push([path, schemaPath]);
    }
  } else {
    console.error('validate 需要 --artifact 或 --run-dir');
    return 2;
  }

  for (const [path, schemaPath] of targets) {
    let data: Obj;
    try {
      data = loadJson(path);
    } catch (error) {
      errors.push(`${path}：JSON 无效（${errText(error)}）`);
      continue;
    }
    for (const error of validateArtifact(data, schemaPath, SCHEMAS_DIR)) {
      errors.push(`${path}：${error}`);
    }
  }

  if (errors.length > 0) {
    for (const error of errors) console.log(error);
    return 1;
  }
  console.log(`已校验 ${targets.length} 个产物`);
  return 0;
}

function _cmd_build_traceability(args: Args): number {
  const runDir = String(args.run_dir);
  const artifacts = _load_artifacts(runDir);
  const result = build_traceability(artifacts);
  writeJsonAtomic(join(runDir, 'artifacts', 'traceability.json'), result);
  const coverage = result['coverage'] as Obj;
  console.log(
    '可追溯性：需求 ' +
      `${coverage['requirements']['covered']}/${coverage['requirements']['total']}，` +
      '测试点 ' +
      `${coverage['test_points']['covered']}/${coverage['test_points']['total']}`,
  );
  return 0;
}

/**
 * 门禁通过后应写入的阶段状态；返回 null 表示保持原状态不变。
 *
 * HITL 安全不变量：已启用人工评审的触发阶段不能在评审通过前变成 passed。
 * 这里选择“保持原状态不变”，由随后的 open-review 置为 awaiting_review；
 * 只有评审 approved 后的 update-phase --status passed 才能推进阶段。
 */
function _gatePhaseStatus(
  runDir: string,
  phase: string,
  gateStatus: string,
): string | null {
  if (gateStatus !== 'pass') return 'failed';
  const check = checkReviewForPhase(runDir, phase);
  if (check !== null && check.required && !check.ok) {
    return null;
  }
  return 'passed';
}

function _cmd_check_gate(args: Args): number {
  const runDir = String(args.run_dir);
  try {
    return runLock(runDir, { timeout: 2 }, () => {
      const [artifacts, runError] = _artifacts_with_run_metadata(runDir);
      if (runError !== null) {
        console.error(runError);
        return 1;
      }
      const result = checkGate(String(args.gate), artifacts as Obj);
      writeJsonAtomic(join(runDir, 'gates', `${result['gate']}.json`), result);
      recordGate(runDir, String(result['gate']), String(result['status']));
      emitEvent(runDir, 'gate_evaluated', {
        phase: GATE_PHASES[String(result['gate'])] ?? String(result['gate']),
        status: String(result['status']),
        message: `${result['gate']} ${result['status']}`,
      });
      const phase = GATE_PHASES[String(result['gate'])];
      if (phase) {
        const phaseStatus = _gatePhaseStatus(
          runDir,
          phase,
          String(result['status']),
        );
        if (phaseStatus !== null) {
          updatePhase(runDir, phase, phaseStatus);
          emitEvent(runDir, 'phase_finished', {
            phase,
            status: phaseStatus,
            message: `${result['gate']} ${result['status']}`,
          });
        }
      }
      console.log(pyJsonDumps(result, { indent: 2 }));
      return result['status'] === 'pass' ? 0 : 1;
    });
  } catch (error) {
    if (error instanceof LockTimeout) {
      // check-gate 的成功输出本来就是 JSON，超时也保持 JSON。
      return lockedResult(runDir, true);
    }
    throw error;
  }
}

function _cmd_emit_event(args: Args): number {
  const record = emitEvent(String(args.run_dir), String(args.event), {
    phase: String(args.phase),
    agent: args.agent,
    module: args.module,
    status: args.status,
    message: args.message,
    artifact: args.artifact,
  });
  console.log(pyJsonDumps(record, { indent: 2 }));
  return 0;
}

function _cmd_update_phase(args: Args): number {
  const runDir = String(args.run_dir);
  try {
    return runLock(runDir, { timeout: 2 }, () => {
      const phase = String(args.phase);
      const status = String(args.status);
      if (status === 'passed') {
        const check = checkReviewForPhase(runDir, phase);
        if (check && !check.ok) {
          const error = check.error ?? 'review_pending';
          const message = check.blockers[0] ?? `阶段 ${phase} 尚未通过人工评审`;
          if (args.json) {
            console.log(
              pyJsonDumps(
                {
                  ok: false,
                  error,
                  message,
                  review_id: check.review_id,
                  status: check.status,
                },
                { indent: 2 },
              ),
            );
          } else {
            console.error(`${error}：${message}`);
          }
          return 1;
        }
      }
      const run = updatePhase(runDir, phase, status);
      if (status === 'running') {
        emitEvent(runDir, 'phase_started', {
          phase,
          agent: args.agent,
        });
      } else if (['passed', 'failed', 'skipped'].includes(status)) {
        emitEvent(runDir, 'phase_finished', {
          phase,
          agent: args.agent,
          status,
        });
      }
      console.log(pyJsonDumps((run['phases'] as Obj)[phase], { indent: 2 }));
      return 0;
    });
  } catch (error) {
    if (error instanceof LockTimeout) {
      return lockedResult(runDir, args.json === true);
    }
    throw error;
  }
}

function _cmd_update_module(args: Args): number {
  const entry = updateModule(
    String(args.run_dir),
    String(args.phase),
    String(args.module),
    String(args.status),
    { agent: args.agent },
  );
  console.log(pyJsonDumps(entry, { indent: 2 }));
  return 0;
}

function _cmd_run_status(args: Args): number {
  const status = buildRunStatus(String(args.run_dir));
  if (args.json) {
    console.log(pyJsonDumps(status, { indent: 2 }));
  } else {
    const phase = pyOr(status['current_phase'], 'no active phase');
    const progress = status['progress'] as Obj;
    console.log(
      `${status['run_id']}: ${phase} · ` +
        `modules ${progress['finished_modules']}/${progress['total_modules']} · ` +
        `pending ${(status['pending_decisions'] as unknown[]).length}`,
    );
  }
  return 0;
}

function _cmd_complete_run(args: Args): number {
  const runDir = String(args.run_dir);
  let result;
  try {
    result = completeRun(runDir);
  } catch (error) {
    console.error(`complete-run：${errText(error)}`);
    return 1;
  }
  if (args.json) {
    console.log(pyJsonDumps(result, { indent: 2 }));
  } else if (result.state === 'completed') {
    console.log(`${runDir}: completed${result.changed ? '（已写入）' : '（无需变更）'}`);
  } else {
    console.log(`${runDir}: ${result.state}，未完成：${result.blockers.join('；')}`);
  }
  return result.state === 'completed' ? 0 : 1;
}

function _cmd_run_status_batch(args: Args): number {
  const result = buildRunSignals(String(args.root));
  if (args.json) {
    console.log(pyJsonDumps(result, { indent: 2 }));
  } else {
    console.log(`${result.items.length} runs, ${result.errors.length} errors`);
  }
  return 0;
}

function _cmd_run_card(args: Args): number {
  const runDir = String(args.run_dir);
  const card = buildRunCard(runDir, loadConsoleInfo(runDir));
  if (args.json) {
    console.log(pyJsonDumps(card, { indent: 2 }));
  } else {
    console.log(renderRunCard(card));
  }
  return 0;
}

function _cmd_run_timing(args: Args): number {
  const report = buildTimingReport(String(args.run_dir));
  if (args.json) {
    console.log(pyJsonDumps(report, { indent: 2 }));
  } else {
    console.log(
      `${report.run_id}: wall ${report.wall_ms}ms · ` +
        `phases ${report.sum_phase_ms}ms · overlap ${report.overlap_ms}ms`,
    );
    for (const phase of report.phases) {
      console.log(
        `  ${phase.phase} ${phase.status} ${phase.duration_ms ?? '-'}ms`,
      );
    }
  }
  return 0;
}

function _cmd_render_doc(args: Args): number {
  const runDir = String(args.run_dir);
  const artifacts = _load_artifacts(runDir);
  if (args.kind === 'automation') {
    const narrativePath = join(
      runDir,
      'artifacts',
      'automation-assembly-narrative.json',
    );
    const narrative = existsSync(narrativePath) ? loadJson(narrativePath) : null;
    const document = render_automation_document(artifacts, narrative, {
      baselineDir: args.baseline_dir ? String(args.baseline_dir) : null,
    });
    const output = join(runDir, 'final', 'automation-report.md');
    writeTextAtomic(output, document);
    console.log(output);
    return 0;
  }
  const narrativePath = join(runDir, 'artifacts', 'assembly-narrative.json');
  const narrative = existsSync(narrativePath) ? loadJson(narrativePath) : null;
  const document = render_document(artifacts, narrative);
  const output = join(runDir, 'final', 'test-design-report.md');
  writeTextAtomic(output, document);
  console.log(output);
  return 0;
}

function _cmd_plan(args: Args): number {
  const runDir = String(args.run_dir);
  const run = loadJson(join(runDir, 'run.json'));
  const completed = new Set<string>();
  const phases = getOr(run, 'phases', {}) as Obj;
  for (const [phase, info] of Object.entries(phases)) {
    if (
      isDict(info) &&
      ['passed', 'completed'].includes(String(info['status']))
    ) {
      completed.add(phase);
    }
  }
  let moduleGroups: Obj | null = null;
  const modulePath = join(runDir, 'artifacts', 'module-groups.json');
  if (existsSync(modulePath)) {
    moduleGroups = loadJson(modulePath);
  }
  const dag = loadDag(join(ROOT, 'orchestration', 'dag', 'first-design.yaml'));
  const plan = buildPlan(
    dag,
    completed,
    Number(args.max_parallel),
    moduleGroups,
  );
  writeJsonAtomic(join(runDir, 'plan.json'), plan);
  console.log(pyJsonDumps(plan, { indent: 2 }));
  return 0;
}

function _cmd_group_modules(args: Args): number {
  const runDir = String(args.run_dir);
  const artifacts = _load_artifacts(runDir);
  const artifact = pyOr(artifacts['test_point_ir'], {}) as Obj;
  const points = isDict(artifact)
    ? ((artifact['test_points'] as unknown[]) ?? [])
    : [];
  const groups = groupTestPoints(points);
  writeJsonAtomic(join(runDir, 'artifacts', 'module-groups.json'), groups);
  writeJsonAtomic(
    join(runDir, 'artifacts', 'module-plan.json'),
    buildModulePlan(points),
  );
  console.log(pyJsonDumps(groups, { indent: 2 }));
  return 0;
}

function _load_optional_artifact(runDir: string, name: string): Obj | null {
  const path = join(runDir, 'artifacts', name);
  return existsSync(path) ? loadJson(path) : null;
}

function _rows(value: unknown): Obj[] {
  return Array.isArray(value) ? value.filter(isDict) : [];
}

function _requirement_ids_of(obligation: Obj): Set<string> {
  const ids = new Set<string>();
  for (const ref of _rows(obligation['source_refs'])) {
    for (const key of ['requirement_id', 'requirement_ids', 'id']) {
      const value = ref[key];
      if (typeof value === 'string' && value) ids.add(value);
      else if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string' && item) ids.add(item);
        }
      }
    }
  }
  return ids;
}

function _cmd_partition_obligations(args: Args): number {
  const runDir = String(args.run_dir);
  const ledger = _load_optional_artifact(runDir, 'coverage-obligation-ir.json');
  const obligations = _rows(ledger?.['obligations']);
  const requirementIr = _load_optional_artifact(runDir, 'requirement-ir.json');
  const requirements = _rows(requirementIr?.['requirements']);
  const ruleIr = _load_optional_artifact(runDir, 'business-rule-ir.json');
  const rules = _rows(ruleIr?.['rules']);
  const maxShards = Number(args.max_shards ?? 4);
  const shards = partitionObligations(obligations, maxShards);

  const byId = new Map<string, Obj>();
  for (const obligation of obligations) {
    const id = obligation['obligation_id'];
    if (typeof id === 'string' && id) byId.set(id, obligation);
  }

  const planShards = shards.map((shard) => {
    const rows = shard.ids
      .map((id) => byId.get(id))
      .filter((row): row is Obj => row !== undefined);
    const requirementIds = new Set<string>();
    for (const row of rows) {
      for (const id of _requirement_ids_of(row)) requirementIds.add(id);
    }
    const slice = {
      shard_id: shard.shard_id,
      obligation_ids: shard.ids,
      obligations: rows,
      requirements: requirements.filter((row) =>
        requirementIds.has(String(row['id'])),
      ),
      business_rules: rules.filter(
        (rule) =>
          Array.isArray(rule['requirement_ids']) &&
          (rule['requirement_ids'] as unknown[]).some((id) =>
            requirementIds.has(String(id)),
          ),
      ),
    };
    const slicePath = join(
      runDir,
      'artifacts',
      'slices',
      `obligations-${shard.shard_id}.json`,
    );
    writeJsonAtomic(slicePath, slice);
    return { shard_id: shard.shard_id, ids: shard.ids, slice_path: slicePath };
  });

  const plan = {
    artifact_type: 'obligation_shards',
    shard_count: planShards.length,
    shards: planShards,
  };
  const output = args.out
    ? String(args.out)
    : join(runDir, 'artifacts', 'obligation-shards.json');
  writeJsonAtomic(output, plan);
  console.log(pyJsonDumps(plan, { indent: 2 }));
  return 0;
}

function _cmd_partition_test_points(args: Args): number {
  const runDir = String(args.run_dir);
  const testPointIr = _load_optional_artifact(runDir, 'test-point-ir.json');
  const points = _rows(testPointIr?.['test_points']);
  const maxShards = Number(args.max_shards ?? 4);
  const chunkSize = Number(args.chunk_size ?? 12);
  const shards = partitionTestPoints(points, maxShards, chunkSize);
  const plan = {
    artifact_type: 'test_point_shards',
    shard_count: shards.length,
    shards,
  };
  const output = args.out
    ? String(args.out)
    : join(runDir, 'artifacts', 'test-point-shards.json');
  writeJsonAtomic(output, plan);
  console.log(pyJsonDumps(plan, { indent: 2 }));
  return 0;
}

function _cmd_merge_test_points(args: Args): number {
  const runDir = String(args.run_dir);
  const run = loadJson(join(runDir, 'run.json'));
  const pointsDir = join(runDir, 'artifacts', 'test-points');
  let files: string[];
  if (isDirectory(pointsDir)) {
    files = jsonFiles(pointsDir);
  } else {
    const canonical = join(runDir, 'artifacts', 'test-point-ir.json');
    files = existsSync(canonical) ? [canonical] : [];
  }

  if (files.length === 0) {
    console.error('merge-test-points：未找到测试点产物');
    return 1;
  }

  const artifacts: Obj[] = [];
  for (const path of files) {
    let data: Obj;
    try {
      data = loadJson(path);
    } catch (error) {
      console.error(`merge-test-points：无效的 ${path}：${errText(error)}`);
      return 1;
    }
    const schemaPath = schemaForArtifact('test_point_ir', SCHEMAS_DIR);
    const errors = validateArtifact(data, schemaPath, SCHEMAS_DIR);
    if (errors.length > 0) {
      console.error(`merge-test-points：无效的 ${path}：`);
      for (const error of errors) console.error(`  ${error}`);
      return 1;
    }
    artifacts.push(data);
  }

  const [merged, errors] = merge_test_point_irs(artifacts);
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    return 1;
  }

  const points = (merged['test_points'] as unknown[]) ?? [];
  let sourceRefs: unknown[] = [];
  for (const point of points) {
    if (isDict(point) && Array.isArray(point['source_refs'])) {
      sourceRefs.push(...point['source_refs']);
    }
  }
  if (sourceRefs.length === 0) {
    sourceRefs = [{ document: 'merged-test-point-artifacts' }];
  }

  const artifact: Obj = {
    artifact_id: 'TP-IR-MERGED',
    artifact_type: 'test_point_ir',
    schema_version: '1.0',
    project_id: getOr(run, 'project_id', 'UNKNOWN'),
    task_id: getOr(run, 'task_id', getOr(run, 'run_id', 'UNKNOWN')),
    source_refs: sourceRefs,
    created_by: 'atd-tool-plane',
    created_at: utcNow(),
    version: 1,
    content_hash: sha256Text(pySortedJson(merged)),
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    test_points: points,
  };
  sealArtifact(artifact);
  writeJsonAtomic(join(runDir, 'artifacts', 'test-point-ir.json'), artifact);
  console.log(`已合并 ${points.length} 个测试点`);
  return 0;
}

function _cmd_merge_cases(args: Args): number {
  const runDir = String(args.run_dir);
  const run = loadJson(join(runDir, 'run.json'));
  const casesDir = join(runDir, 'artifacts', 'cases');
  let files: string[];
  if (isDirectory(casesDir)) {
    files = jsonFiles(casesDir);
  } else {
    const canonical = join(runDir, 'artifacts', 'test-case-ir.json');
    files = existsSync(canonical) ? [canonical] : [];
  }

  if (files.length === 0) {
    console.error('merge-cases：未找到用例产物');
    return 1;
  }

  const artifacts: Obj[] = [];
  for (const path of files) {
    let data: Obj;
    try {
      data = loadJson(path);
    } catch (error) {
      console.error(`merge-cases：无效的 ${path}：${errText(error)}`);
      return 1;
    }
    const schemaPath = schemaForArtifact('test_case_ir', SCHEMAS_DIR);
    const errors = validateArtifact(data, schemaPath, SCHEMAS_DIR);
    if (errors.length > 0) {
      console.error(`merge-cases：无效的 ${path}：`);
      for (const error of errors) console.error(`  ${error}`);
      return 1;
    }
    artifacts.push(data);
  }

  const [merged, errors] = merge_case_irs(artifacts);
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    return 1;
  }

  const cases = (merged['test_cases'] as unknown[]) ?? [];
  let sourceRefs: unknown[] = [];
  for (const testCase of cases) {
    if (isDict(testCase) && Array.isArray(testCase['source_refs'])) {
      sourceRefs.push(...testCase['source_refs']);
    }
  }
  if (sourceRefs.length === 0) {
    sourceRefs = [{ document: 'merged-case-artifacts' }];
  }

  const artifact: Obj = {
    artifact_id: 'TC-IR-MERGED',
    artifact_type: 'test_case_ir',
    schema_version: '1.0',
    project_id: getOr(run, 'project_id', 'UNKNOWN'),
    task_id: getOr(run, 'task_id', getOr(run, 'run_id', 'UNKNOWN')),
    source_refs: sourceRefs,
    created_by: 'atd-tool-plane',
    created_at: utcNow(),
    version: 1,
    content_hash: sha256Text(pySortedJson(merged)),
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    test_cases: cases,
  };
  sealArtifact(artifact);
  writeJsonAtomic(join(runDir, 'artifacts', 'test-case-ir.json'), artifact);
  console.log(`已合并 ${cases.length} 个用例`);
  return 0;
}

/** 读取并校验一份代理信封（任务或结果）。 */
function _load_envelope_file(path: string, label: string): AgentEnvelope {
  let data: unknown;
  try {
    data = loadJson(path);
  } catch (error) {
    throw new ValueError(`${label}：无法读取 ${path}：${errText(error)}`);
  }
  if (!isDict(data)) {
    throw new ValueError(`${label}：${path} 必须是 JSON 对象`);
  }
  const errors = validateEnvelope(data);
  if (errors.length > 0) {
    throw new ValueError(`${label}：${path} 不是合法的信封：${errors.join('；')}`);
  }
  return data as unknown as AgentEnvelope;
}

function _cmd_enqueue_task(args: Args): number {
  try {
    const stage = String(args.stage);
    const envelope = _load_envelope_file(String(args.input), 'enqueue-task');
    if (envelope.stage !== stage) {
      throw new ValueError(
        `enqueue-task：信封 stage ${envelope.stage} 与 --stage ${stage} 不一致`,
      );
    }
    const status = enqueueTask(String(args.run_dir), envelope);
    console.log(
      pyJsonDumps({ status, task_id: envelope.task_id, stage }, { indent: 2 }),
    );
    return 0;
  } catch (error) {
    console.error(`enqueue-task：${errText(error)}`);
    return 1;
  }
}

function _cmd_claim_task(args: Args): number {
  try {
    const claimed = claimTask(String(args.run_dir), String(args.stage), {
      workerId: String(args.worker),
      leaseMs: Number(args.lease_ms),
    });
    if (args.json) {
      console.log(pyJsonDumps(claimed, { indent: 2 }));
    } else if (claimed) {
      console.log(`${claimed.task_id} claimed by ${String(args.worker)}`);
    } else {
      console.log('no claimable task');
    }
    return 0;
  } catch (error) {
    console.error(`claim-task：${errText(error)}`);
    return 1;
  }
}

function _cmd_complete_task(args: Args): number {
  try {
    const taskId = String(args.id);
    const result = _load_envelope_file(String(args.result), 'complete-task');
    completeTask(String(args.run_dir), String(args.stage), taskId, result);
    console.log(pyJsonDumps({ status: 'done', task_id: taskId }, { indent: 2 }));
    return 0;
  } catch (error) {
    console.error(`complete-task：${errText(error)}`);
    return 1;
  }
}

function _cmd_fail_task(args: Args): number {
  try {
    const taskId = String(args.id);
    const status = failTask(
      String(args.run_dir),
      String(args.stage),
      taskId,
      String(args.error),
      Number(args.max_attempts),
    );
    console.log(pyJsonDumps({ status, task_id: taskId }, { indent: 2 }));
    return 0;
  } catch (error) {
    console.error(`fail-task：${errText(error)}`);
    return 1;
  }
}

function _cmd_list_tasks(args: Args): number {
  try {
    const tasks = listTasks(String(args.run_dir), String(args.stage));
    if (args.json) {
      console.log(pyJsonDumps(tasks, { indent: 2 }));
    } else {
      for (const [state, ids] of Object.entries(tasks)) {
        console.log(`${state}: ${ids.length > 0 ? ids.join(', ') : '-'}`);
      }
    }
    return 0;
  } catch (error) {
    console.error(`list-tasks：${errText(error)}`);
    return 1;
  }
}

function _cmd_reduce_stage(args: Args): number {
  try {
    const expected = String(args.expected)
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
    const reduction = reduceStage(
      String(args.run_dir),
      String(args.stage),
      expected,
    );
    if (args.json) {
      console.log(pyJsonDumps(reduction, { indent: 2 }));
    } else {
      console.log(
        `${reduction.stage}: ${reduction.status} ` +
          `（完成 ${reduction.completed.length}/${expected.length}）`,
      );
    }
    return 0;
  } catch (error) {
    console.error(`reduce-stage：${errText(error)}`);
    return 1;
  }
}

function _cmd_change_set(args: Args): number {
  const base = loadJson(String(args.base)) as Obj;
  const candidate = loadJson(String(args.candidate)) as Obj;
  const impact = loadJson(String(args.impact));
  const result = buildChangeSet(
    base,
    candidate,
    impact,
    String(args.base_version),
    String(args.target_version),
  );

  if (args.run_dir) {
    const runDir = String(args.run_dir);
    const run = loadJson(join(runDir, 'run.json'));
    const changeSetId = `CS-${getOr(run, 'run_id', 'RUN')}`;
    const artifact: Obj = {
      artifact_id: changeSetId,
      artifact_type: 'change_set',
      schema_version: '1.0',
      project_id: getOr(run, 'project_id', 'UNKNOWN'),
      task_id: getOr(run, 'task_id', getOr(run, 'run_id', 'UNKNOWN')),
      source_refs: [{ document: 'change-set' }],
      created_by: 'atd-tool-plane',
      created_at: utcNow(),
      version: 1,
      content_hash: sha256Text(pySortedJson(result)),
      status: 'draft',
      quality_status: 'pending',
      lineage: [],
      supersedes: null,
      change_set_id: changeSetId,
      base_version: result['base_version'],
      target_version: result['target_version'],
      changes: result['changes'],
      review_status: result['review_status'],
    };
    sealArtifact(artifact);
    writeJsonAtomic(String(args.out), artifact);
    console.log(pyJsonDumps(artifact, { indent: 2 }));
    return 0;
  }

  writeJsonAtomic(String(args.out), result);
  console.log(pyJsonDumps(result, { indent: 2 }));
  return 0;
}

function _cmd_change_set_from_run(args: Args): number {
  const runDir = String(args.run_dir);
  const baselinePath = join(
    String(args.baseline_dir),
    'artifacts',
    'test-case-ir.json',
  );
  const candidatePath = join(runDir, 'artifacts', 'test-case-ir.json');
  if (!existsSync(baselinePath)) {
    console.error(`change-set-from-run：找不到基线用例产物： ${baselinePath}`);
    return 1;
  }
  if (!existsSync(candidatePath)) {
    console.error(
      'change-set-from-run：找不到合并后的用例产物；请先运行 merge-incremental',
    );
    return 1;
  }

  const baseline = loadJson(baselinePath);
  const candidate = loadJson(candidatePath);
  const impact = loadJson(String(args.impact));
  const result = buildChangeSetFromCases(
    (baseline['test_cases'] as Obj[]) ?? [],
    (candidate['test_cases'] as Obj[]) ?? [],
    impact,
    String(args.base_version),
    String(args.target_version),
  );

  const run = loadJson(join(runDir, 'run.json'));
  const changeSetId = `CS-${getOr(run, 'run_id', 'RUN')}`;
  const artifact: Obj = {
    artifact_id: changeSetId,
    artifact_type: 'change_set',
    schema_version: '1.0',
    project_id: getOr(run, 'project_id', 'UNKNOWN'),
    task_id: getOr(run, 'task_id', getOr(run, 'run_id', 'UNKNOWN')),
    source_refs: [{ document: 'merged-case-ir' }],
    created_by: 'atd-tool-plane',
    created_at: utcNow(),
    version: 1,
    content_hash: sha256Text(pySortedJson(result)),
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    change_set_id: changeSetId,
    base_version: result['base_version'],
    target_version: result['target_version'],
    changes: result['changes'],
    review_status: result['review_status'],
  };
  sealArtifact(artifact);
  writeJsonAtomic(String(args.out), artifact);
  console.log(pyJsonDumps(artifact, { indent: 2 }));
  return 0;
}

function _cmd_change_plan(args: Args): number {
  const runDir = String(args.run_dir);
  const impact = loadJson(String(args.impact));
  const artifacts = _load_artifacts(runDir);
  const plan = buildChangePlan(impact, artifacts);
  writeJsonAtomic(String(args.out), plan);
  console.log(pyJsonDumps(plan, { indent: 2 }));
  return 0;
}

function _cmd_merge_incremental(args: Args): number {
  const runDir = String(args.run_dir);
  const baselinePath = join(
    String(args.baseline_dir),
    'artifacts',
    'test-case-ir.json',
  );
  if (!existsSync(baselinePath)) {
    console.error(`merge-incremental：找不到基线用例产物： ${baselinePath}`);
    return 1;
  }

  const baseline = loadJson(baselinePath);
  let baselineCases = baseline['test_cases'];
  if (!Array.isArray(baselineCases)) baselineCases = [];

  const changed: Obj[] = [];
  const incrementalDir = join(runDir, 'artifacts', 'incremental');
  if (isDirectory(incrementalDir)) {
    for (const path of jsonFiles(incrementalDir)) {
      let data: Obj;
      try {
        data = loadJson(path);
      } catch (error) {
        console.error(`merge-incremental：无效的 ${path}：${errText(error)}`);
        return 1;
      }
      const cases = data['test_cases'];
      if (Array.isArray(cases)) {
        changed.push(...(cases as Obj[]));
      }
    }
  }

  const [merged, errors] = mergeIncrementalCases(
    baselineCases as Obj[],
    changed,
  );
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    return 1;
  }

  const run = loadJson(join(runDir, 'run.json'));
  let sourceRefs: unknown[] = [];
  for (const testCase of merged) {
    if (isDict(testCase) && Array.isArray(testCase['source_refs'])) {
      sourceRefs.push(...testCase['source_refs']);
    }
  }
  if (sourceRefs.length === 0) {
    sourceRefs = [{ document: 'incremental-merge' }];
  }

  let baseVersion = getOr(baseline, 'version', 1);
  if (typeof baseVersion !== 'number' || !Number.isInteger(baseVersion)) {
    baseVersion = 1;
  }
  const baseArtifactId = baseline['artifact_id'];
  const lineage = [...((baseline['lineage'] as unknown[]) ?? [])];
  if (pyTruthy(baseArtifactId)) {
    lineage.push(baseArtifactId);
  }

  const artifact: Obj = {
    artifact_id: 'TC-IR-INCREMENTAL',
    artifact_type: 'test_case_ir',
    schema_version: '1.0',
    project_id: getOr(run, 'project_id', 'UNKNOWN'),
    task_id: getOr(run, 'task_id', getOr(run, 'run_id', 'UNKNOWN')),
    source_refs: sourceRefs,
    created_by: 'atd-tool-plane',
    created_at: utcNow(),
    version: (baseVersion as number) + 1,
    content_hash: sha256Text(pySortedJson({ test_cases: merged })),
    status: 'draft',
    quality_status: 'pending',
    lineage,
    supersedes: baseArtifactId ?? null,
    test_cases: merged,
  };
  sealArtifact(artifact);
  writeJsonAtomic(join(runDir, 'artifacts', 'test-case-ir.json'), artifact);
  console.log(`已合并 ${merged.length} 个用例`);
  return 0;
}

function _cmd_publish_baseline(args: Args): number {
  const runDir = String(args.run_dir);
  const runPath = join(runDir, 'run.json');
  if (!existsSync(runPath)) {
    console.error('publish-baseline：缺少 run.json，无法校验必需的门禁');
    return 1;
  }
  const run = loadJson(runPath);
  const gate = run['dag'] === 'change' ? 'C-G4' : 'G5';
  let result: string;
  try {
    result = publishBaseline(
      runDir,
      String(args.baseline_dir),
      gate,
    );
  } catch (error) {
    console.error(`publish-baseline：${errText(error)}`);
    return 1;
  }
  console.log(result);
  return 0;
}

function _cmd_seal_automation_baseline(args: Args): number {
  const json = args.json === true;
  try {
    const result = sealAutomationBaseline({
      runDir: String(args.run_dir),
      baselineDir: String(args.baseline_dir),
      ...(args.gate !== undefined
        ? { gate: String(args.gate) as 'E-G5' | 'E-C-G5' }
        : {}),
    });
    if (json) {
      console.log(
        pyJsonDumps(
          {
            baseline_dir: result.baselineDir,
            manifest_path: result.manifestPath,
            manifest: result.manifest,
          },
          { indent: 2 },
        ),
      );
    } else {
      console.log(result.manifestPath);
    }
    return 0;
  } catch (error) {
    const message = errText(error);
    if (json) {
      console.log(
        pyJsonDumps(
          { ok: false, error: 'seal_automation_baseline', message },
          { indent: 2 },
        ),
      );
    } else {
      console.error(`seal-automation-baseline：${message}`);
    }
    return 1;
  }
}

function _cmd_publish_automation_code(args: Args): number {
  const json = args.json === true;
  try {
    const result = publishAutomationCode({
      runDir: String(args.run_dir),
      baselineDir: String(args.baseline_dir),
      targetRoot: String(args.target_root),
      force: args.force === true,
      dryRun: args.dry_run === true,
      allowContract: args.allow_contract === true,
    });
    const status = String(result.record['status']);
    if (json) {
      console.log(
        pyJsonDumps(
          {
            record_path: result.recordPath,
            status,
            dry_run: result.record['dry_run'] === true,
            assurance_scope: result.record['assurance_scope'] ?? null,
            assurance_open: result.record['assurance_open'] === true,
            files: result.record['files'] ?? [],
            error: result.record['error'] ?? null,
            record: result.record,
          },
          { indent: 2 },
        ),
      );
    } else {
      console.log(result.recordPath);
      console.log(
        `发布：${status}` +
          (result.record['dry_run'] === true ? '（dry-run）' : ''),
      );
    }
    return status === 'published' ? 0 : 1;
  } catch (error) {
    const message = errText(error);
    if (json) {
      console.log(
        pyJsonDumps(
          { ok: false, error: 'publish_automation_code', message },
          { indent: 2 },
        ),
      );
    } else {
      console.error(`publish-automation-code：${message}`);
    }
    return 1;
  }
}

function _cmd_compare_baseline(args: Args): number {
  const result = compareBaselines(String(args.old), String(args.new));
  console.log(pyJsonDumps(result, { indent: 2 }));
  return 0;
}

function _cmd_doc_diff(args: Args): number {
  let oldText: string;
  let newText: string;
  try {
    [oldText] = extractText(String(args.old));
    [newText] = extractText(String(args.new));
  } catch (error) {
    console.error(`doc-diff：${errText(error)}`);
    return 1;
  }
  let run: Obj = {};
  if (args.run_dir) {
    run = loadJson(join(String(args.run_dir), 'run.json'));
  }
  const artifact = buildDocumentDiffIr(
    oldText,
    newText,
    String(args.document_id),
    String(args.old_version),
    String(args.new_version),
    getOr(run, 'project_id', 'UNKNOWN'),
    getOr(run, 'task_id', getOr(run, 'run_id', 'UNKNOWN')),
    getOr(run, 'created_at', '1970-01-01T00:00:00Z'),
  );
  sealArtifact(artifact);
  writeJsonAtomic(String(args.out), artifact);
  console.log(pyJsonDumps(artifact, { indent: 2 }));
  return 0;
}

function _cmd_impact(args: Args): number {
  const runDir = String(args.run_dir);
  const changeIr = loadJson(String(args.change));
  const runPath = join(runDir, 'run.json');
  const run = existsSync(runPath) ? loadJson(runPath) : {};
  const traceabilityPath = join(runDir, 'artifacts', 'traceability.json');
  let traceability: Obj;
  if (existsSync(traceabilityPath)) {
    traceability = loadJson(traceabilityPath);
  } else {
    traceability = build_traceability(loadRunArtifacts(runDir));
  }
  const assets = loadRunArtifacts(runDir);
  const artifact = buildImpactIr(
    changeIr,
    traceability,
    assets,
    getOr(run, 'project_id', 'UNKNOWN'),
    getOr(run, 'task_id', getOr(run, 'run_id', 'UNKNOWN')),
    getOr(run, 'created_at', '1970-01-01T00:00:00Z'),
  );
  sealArtifact(artifact);
  writeJsonAtomic(String(args.out), artifact);
  console.log(pyJsonDumps(artifact, { indent: 2 }));
  return 0;
}

function _cmd_verify_regression(args: Args): number {
  const runDir = String(args.run_dir);
  const baselinePath = join(
    String(args.baseline_dir),
    'artifacts',
    'test-case-ir.json',
  );
  const mergedPath = join(runDir, 'artifacts', 'test-case-ir.json');
  if (!existsSync(baselinePath) || !existsSync(mergedPath)) {
    console.error(
      'verify-regression：需要基线用例产物和合并后的用例产物',
    );
    return 1;
  }
  const baseline = loadJson(baselinePath);
  const merged = loadJson(mergedPath);
  const changeSet = loadJson(String(args.change_set));
  const result = verifyUnaffected(
    (baseline['test_cases'] as Obj[]) ?? [],
    (merged['test_cases'] as Obj[]) ?? [],
    changeSet,
  );
  const run = loadJson(join(runDir, 'run.json'));
  const artifact: Obj = {
    artifact_id: 'UAV-1',
    artifact_type: 'unaffected_verification',
    schema_version: '1.0',
    project_id: getOr(run, 'project_id', 'UNKNOWN'),
    task_id: getOr(run, 'task_id', getOr(run, 'run_id', 'UNKNOWN')),
    source_refs: [{ document: 'baseline-case-ir' }],
    created_by: 'atd-tool-plane',
    created_at: utcNow(),
    version: 1,
    content_hash: sha256Text(pySortedJson(result)),
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    verification_status: result['status'],
    checked: result['checked'],
    unexpected: result['unexpected'],
  };
  sealArtifact(artifact);
  writeJsonAtomic(String(args.out), artifact);
  console.log(pyJsonDumps(artifact, { indent: 2 }));
  return result['status'] === 'pass' ? 0 : 1;
}

function _cmd_select_methods(args: Args): number {
  const runDir = String(args.run_dir);
  const artifacts = _load_artifacts(runDir);
  const requirements = isDict(artifacts['requirement_ir'])
    ? ((artifacts['requirement_ir']['requirements'] as unknown[]) ?? [])
    : [];
  const experiences = isDict(artifacts['experience_context'])
    ? ((artifacts['experience_context']['experiences'] as unknown[]) ?? [])
    : [];
  const catalogPath = args.catalog
    ? String(args.catalog)
    : join(ROOT, 'methods', 'catalog.json');
  const catalog = loadMethodsCatalog(catalogPath);
  const runPath = join(runDir, 'run.json');
  const run = existsSync(runPath) ? loadJson(runPath) : {};
  const artifact = buildMethodSelection(
    requirements as Obj[],
    catalog,
    experiences.length > 0,
    getOr(run, 'project_id', 'UNKNOWN'),
    getOr(run, 'task_id', getOr(run, 'run_id', 'UNKNOWN')),
    getOr(run, 'created_at', '1970-01-01T00:00:00Z'),
  );
  const output = args.out
    ? String(args.out)
    : join(runDir, 'artifacts', 'method-selection.json');
  writeJsonAtomic(output, artifact);
  console.log(pyJsonDumps(artifact, { indent: 2 }));
  return 0;
}

function _write_conflict_report(path: string | null, conflicts: string[]): void {
  if (!path) return;
  writeJsonAtomic(path, {
    status: conflicts.length > 0 ? 'fail' : 'pass',
    conflicts,
  });
}

function _rule_roots(args: Args): string[] {
  const values = (args.rules_root as string[] | undefined) ?? ['rules'];
  return values.map((value) => String(value));
}

function _cmd_select_rules(args: Args): number {
  const [rules, layerErrors] = loadRuleLayersMulti(_rule_roots(args));
  if (layerErrors.length > 0) {
    for (const error of layerErrors) console.error(error);
    _write_conflict_report(
      args.report ? String(args.report) : null,
      layerErrors,
    );
    return 1;
  }
  const errors = validateRules(rules);
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    _write_conflict_report(args.report ? String(args.report) : null, errors);
    return 1;
  }
  const [effective, conflicts] = resolveRuleConflicts(rules);
  if (conflicts.length > 0) {
    for (const conflict of conflicts) console.error(conflict);
    _write_conflict_report(
      args.report ? String(args.report) : null,
      conflicts,
    );
    return 1;
  }
  const scopes = (args.scope as string[] | undefined) ?? [...SCOPES];
  const facts = args.facts ? new Set(args.facts as string[]) : null;
  const [selected] = selectRulesLayered(effective, scopes, facts);
  _write_conflict_report(args.report ? String(args.report) : null, []);
  if (args.out) {
    writeJsonAtomic(String(args.out), selected);
  }
  console.log(pyJsonDumps(selected, { indent: 2 }));
  return 0;
}

function _cmd_check_rules(args: Args): number {
  const runDir = String(args.run_dir);
  const [rules, layerErrors] = loadRuleLayersMulti(_rule_roots(args));
  if (layerErrors.length > 0) {
    for (const error of layerErrors) console.error(error);
    return 1;
  }
  const validationErrors = validateRules(rules);
  if (validationErrors.length > 0) {
    for (const error of validationErrors) console.error(error);
    return 1;
  }
  const [effective, conflicts] = resolveRuleConflicts(rules);
  if (conflicts.length > 0) {
    for (const conflict of conflicts) console.error(conflict);
    writeJsonAtomic(join(runDir, 'gates', 'rule-conflicts.json'), {
      status: 'fail',
      conflicts,
    });
    return 1;
  }
  const scopes = (args.scope as string[] | undefined) ?? [...SCOPES];
  const facts = args.facts ? new Set(args.facts as string[]) : null;
  const [selected] = selectRulesLayered(effective, scopes, facts);
  const [artifacts, runError] = _artifacts_with_run_metadata(runDir);
  if (runError !== null) {
    console.error(runError);
    return 1;
  }
  const errors: string[] = [];
  for (const rule of selected) {
    errors.push(...checkRuleCompliance(rule, artifacts));
  }
  const result = {
    status: errors.length === 0 ? 'pass' : 'fail',
    errors,
  };
  writeJsonAtomic(join(runDir, 'gates', 'rules.json'), result);
  console.log(pyJsonDumps(result, { indent: 2 }));
  return errors.length === 0 ? 0 : 1;
}

function _cmd_parse_docs(args: Args): number {
  const runDir = String(args.run_dir);
  const runPath = join(runDir, 'run.json');
  const run = existsSync(runPath) ? loadJson(runPath) : {};
  const path = String(args.doc);
  let dataFormat = String(args.format);
  if (dataFormat === 'auto') {
    const suffix = extname(path).toLowerCase();
    if (['.yaml', '.yml', '.json'].includes(suffix)) {
      const text = readFileSync(path, 'utf8');
      dataFormat = text.toLowerCase().includes('openapi') ? 'openapi' : 'text';
    } else if (suffix === '.md') {
      dataFormat = 'markdown';
    } else if (['.pdf', '.docx', '.xlsx'].includes(suffix)) {
      dataFormat = suffix.slice(1);
    } else {
      dataFormat = 'text';
    }
  }

  const redactMode = args.redact === 'auto' ? 'secrets' : String(args.redact);
  let redactionPatterns;
  try {
    redactionPatterns = args.redaction_patterns
      ? loadPatterns(String(args.redaction_patterns))
      : patternsFromEnv();
  } catch (error) {
    console.error(`parse-docs：${errText(error)}`);
    return 1;
  }
  let artifact: Obj;
  let defaultName: string;
  try {
    if (dataFormat === 'openapi') {
      artifact = buildInterfaceIr(
        path,
        String(args.document_id),
        String(args.version),
        getOr(run, 'project_id', 'UNKNOWN'),
        getOr(run, 'task_id', getOr(run, 'run_id', 'UNKNOWN')),
        getOr(run, 'created_at', '1970-01-01T00:00:00Z'),
        redactMode,
        redactionPatterns,
      );
      defaultName = 'interface-ir.json';
    } else {
      artifact = buildDocumentIr(
        path,
        String(args.document_id),
        String(args.version),
        getOr(run, 'project_id', 'UNKNOWN'),
        getOr(run, 'task_id', getOr(run, 'run_id', 'UNKNOWN')),
        getOr(run, 'created_at', '1970-01-01T00:00:00Z'),
        null,
        redactMode,
        redactionPatterns,
      );
      defaultName = 'document-ir.json';
    }
  } catch (error) {
    console.error(`parse-docs：${errText(error)}`);
    return 1;
  }

  if (args.block_on_redactions && pyTruthy(artifact['redactions'])) {
    console.error(
      pyJsonDumps({
        status: 'blocked',
        reason: '检测到敏感值',
        redactions: artifact['redactions'],
      }),
    );
    return 1;
  }

  const output = args.out
    ? String(args.out)
    : join(runDir, 'artifacts', defaultName);
  writeJsonAtomic(output, artifact);
  console.log(pyJsonDumps(artifact, { indent: 2 }));
  return 0;
}

function _cmd_eval(args: Args): number {
  const runDir = String(args.run_dir);
  const thresholds = loadJson(String(args.thresholds));
  const result = evaluate_run(runDir, thresholds);
  writeJsonAtomic(join(runDir, 'final', 'eval-report.json'), result);
  console.log(pyJsonDumps(result, { indent: 2 }));
  return result['status'] === 'pass' ? 0 : 1;
}

function _cmd_selftest(_args: Args): number {
  console.log('ATD 工具平面状态正常');
  console.log(`根目录：${ROOT}`);
  console.log(`schema 目录：${SCHEMAS_DIR}`);
  console.log('运行测试：npm run test:atd');
  return 0;
}

function _cmd_security_check(args: Args): number {
  const errors = checkPath(String(args.path), 'path');
  const result = {
    allowed: errors.length === 0,
    path: resolve(expandUser(String(args.path))),
    roots: allowedRoots().map((root) => String(root)),
    errors,
  };
  console.log(pyJsonDumps(result, { indent: 2 }));
  return errors.length === 0 ? 0 : 1;
}

function _cmd_redact(args: Args): number {
  const text = readFileSync(String(args.doc), 'utf8');
  let patterns;
  try {
    patterns = args.patterns
      ? loadPatterns(String(args.patterns))
      : patternsFromEnv();
  } catch (error) {
    console.error(`redact: ${errText(error)}`);
    return 1;
  }
  const [redacted, findings] = redactText(
    text,
    String(args.mode),
    patterns,
  );
  if (args.block_on_redactions && findings.length > 0) {
    console.error(
      pyJsonDumps({
        status: 'blocked',
        reason: '检测到敏感值',
        findings,
      }),
    );
    return 1;
  }
  if (args.out) {
    writeTextAtomic(String(args.out), redacted);
  }
  console.log(
    pyJsonDumps(
      {
        redacted: findings.length > 0,
        findings,
        output: args.out ? String(args.out) : null,
      },
      { indent: 2 },
    ),
  );
  return 0;
}

function _cmd_transition_artifact(args: Args): number {
  let artifact: Obj;
  try {
    artifact = transitionArtifactInRun(
      String(args.run_dir),
      String(args.artifact),
      String(args.to),
      args.quality_status === undefined ? null : String(args.quality_status),
      args.gate === undefined ? null : String(args.gate),
    );
  } catch (error) {
    console.error(`transition-artifact：${errText(error)}`);
    return 1;
  }
  console.log(pyJsonDumps(artifact, { indent: 2 }));
  return 0;
}

function _cmd_approve_automation_artifacts(args: Args): number {
  try {
    const runDir = String(args.run_dir);
    const runPath = join(runDir, 'run.json');
    if (!existsSync(runPath)) {
      throw new ValueError(`缺少 run.json：${runPath}`);
    }
    const profile = readAutomationProfile(loadJson(runPath));
    if (profile === null) {
      throw new ValueError('run.json 缺少 automation profile');
    }
    const phase = String(args.phase ?? 'all') as
      | 'pre-review'
      | 'post-review'
      | 'all';
    const result = approveAutomationArtifacts({
      runDir,
      profile,
      phases: phase,
    });
    // status 供 DSH 工作流的 requirePass 直接消费；blockers 仍为权威细节。
    const output = {
      status: result.blockers.length === 0 ? 'pass' : 'fail',
      approved: result.approved,
      blockers: result.blockers,
    };
    console.log(pyJsonDumps(output, { indent: 2 }));
    return result.blockers.length === 0 ? 0 : 1;
  } catch (error) {
    console.error(`approve-automation-artifacts：${errText(error)}`);
    return 1;
  }
}

function _cmd_verify_lifecycle(args: Args): number {
  const result = verifyLifecycle(String(args.run_dir), {
    strict: Boolean(args.strict),
    baselineDir: args.baseline_dir ? String(args.baseline_dir) : null,
  });
  console.log(pyJsonDumps(result, { indent: 2 }));
  return result['status'] === 'pass' ? 0 : 1;
}

function _cmd_validate_model_output(args: Args): number {
  const result = validateModelOutput(
    String(args.file),
    args.artifact_type === undefined ? null : String(args.artifact_type),
  );
  console.log(pyJsonDumps(result, { indent: 2 }));
  return result['status'] === 'pass' ? 0 : 1;
}

function _cmd_recover_lifecycle(args: Args): number {
  const runDir = String(args.run_dir);
  const recovered = recoverLifecycle(runDir);
  console.log(
    pyJsonDumps(
      {
        run_dir: runDir,
        recovered,
      },
      { indent: 2 },
    ),
  );
  return 0;
}

function _cmd_migrate_run(args: Args): number {
  const result = migrate_run(String(args.run_dir), Boolean(args.apply));
  console.log(pyJsonDumps(result, { indent: 2 }));
  return result['status'] === 'pass' ? 0 : 1;
}

/* ------------------------------------------------------------------ */
/* 自动化设计 / 规划 / 骨架 / 校验                                       */
/* ------------------------------------------------------------------ */

function _optionalString(value: unknown): string | undefined {
  return value === undefined || value === null ? undefined : String(value);
}

function _optionalCodeRoot(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return resolve(String(value));
}

function _cmd_derive_automation_design(args: Args): number {
  const dryRun = Boolean(args.dry_run);
  const result = deriveAutomationDesign({
    runDir: String(args.run_dir),
    projectId: String(args.project),
    taskId: _optionalString(args.task),
    interfacePath: _optionalString(args.interface),
    keywordRegistryPath: _optionalString(args.keyword_registry),
    apply: !dryRun,
  });

  // 已有自动化产物但缺 profile 时补 derived；已有 profile 不改。
  if (!dryRun && existsSync(join(String(args.run_dir), 'run.json'))) {
    try {
      ensureAutomationProfile(String(args.run_dir), {
        enabled: true,
        scope: 'full',
        profileSource: 'derived',
      });
    } catch (error) {
      console.error(`derive-automation-design：${errText(error)}`);
      return 1;
    }
  }

  if (args.json) {
    console.log(pyJsonDumps(result, { indent: 2 }));
    return 0;
  }

  const design = result.design as Obj;
  const capabilities = Array.isArray(design['capabilities'])
    ? design['capabilities']
    : [];
  const bindings = Array.isArray(design['bindings']) ? design['bindings'] : [];
  const unresolved = Array.isArray(design['unresolved'])
    ? design['unresolved']
    : [];
  console.log(
    `自动化设计：${capabilities.length} 个能力，${bindings.length} 条绑定，` +
      `${unresolved.length} 个未解析` +
      (dryRun ? '（dry-run，未写入）' : ''),
  );
  console.log(result.designPath);
  console.log(result.keywordPath);
  return 0;
}

function _cmd_plan_automation(args: Args): number {
  const codeRoot = _optionalCodeRoot(args.code_root);
  const result = planAutomation({
    runDir: String(args.run_dir),
    projectId: String(args.project),
    taskId: _optionalString(args.task),
    envType: _optionalString(args.env_type),
    testbed: _optionalString(args.testbed) ?? null,
    ...(codeRoot !== undefined ? { codeRoot } : {}),
  });

  if (args.json) {
    console.log(pyJsonDumps(result.plan, { indent: 2 }));
    return 0;
  }

  const plan = result.plan as Obj;
  const items = Array.isArray(plan['items']) ? plan['items'] : [];
  const shards = Array.isArray(plan['shards']) ? plan['shards'] : [];
  console.log(`自动化计划：${items.length} 个用例，${shards.length} 个分片`);
  console.log(result.planPath);
  return 0;
}

function _cmd_scaffold_automation(args: Args): number {
  const codeRoot = _optionalCodeRoot(args.code_root);
  const result = scaffoldAutomation({
    runDir: String(args.run_dir),
    projectId: String(args.project),
    taskId: _optionalString(args.task),
    ...(codeRoot !== undefined ? { codeRoot } : {}),
  });

  if (args.json) {
    console.log(pyJsonDumps(result.manifest, { indent: 2 }));
    return 0;
  }

  const manifest = result.manifest as Obj;
  const artifacts = Array.isArray(manifest['artifacts'])
    ? manifest['artifacts']
    : [];
  console.log(`自动化骨架：${artifacts.length} 个文件`);
  console.log(result.manifestPath);
  return 0;
}

function _cmd_sync_automation_code(args: Args): number {
  const codeRoot = _optionalCodeRoot(args.code_root);
  try {
    const result = syncAutomationCode({
      runDir: String(args.run_dir),
      manifestPath: _optionalString(args.manifest),
      ...(codeRoot !== undefined ? { codeRoot } : {}),
    });

    if (args.json) {
      console.log(pyJsonDumps(result, { indent: 2 }));
      return 0;
    }

    console.log(
      `代码同步：更新 ${result.updated} 个，未变 ${result.unchanged} 个`,
    );
    console.log(result.manifestPath);
    return 0;
  } catch (error) {
    console.error(errText(error));
    return 1;
  }
}

function _cmd_validate_code(args: Args): number {
  const codeRoot = _optionalCodeRoot(args.code_root);
  const result = validateCode({
    runDir: String(args.run_dir),
    manifestPath: _optionalString(args.manifest),
    ...(codeRoot !== undefined ? { codeRoot } : {}),
  });

  if (args.json) {
    console.log(pyJsonDumps(result.report, { indent: 2 }));
  } else {
    console.log(`代码校验：${result.status}`);
    for (const blocker of result.blockers) console.log(`  阻断：${blocker}`);
    for (const warning of result.warnings) console.log(`  警告：${warning}`);
    console.log(result.reportPath);
  }
  return result.status === 'pass' ? 0 : 1;
}

const EXECUTION_PLAN_PATH = join('artifacts', 'automation-plan-ir.json');

type MockResultEntry = {
  case_id: string;
  status: ExecutionCaseResult['status'];
  failure_category?: ExecutionCaseResult['failure_category'];
  skip_reason?: string | null;
  message?: string | null;
  duration_ms?: number;
};

function _buildExecutionAdapter(provider: string): ExecutionAdapter {
  if (provider === 'mock-pytest') return new MockExecutionAdapter();
  if (provider === 'pytest-local') return new PytestLocalAdapter();
  throw new ValueError(`未知的执行 provider：${provider}`);
}

/** 读取任意 JSON（对象或数组）；`loadJson` 只接受对象，原始结果可能是数组。 */
function _readJsonAny(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new ValueError(`无法读取 ${path}：${errText(error)}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ValueError(`${path}：JSON 无效（${errText(error)}）`);
  }
}

/** codeRoot：显式参数 > 指定计划的 code_root > 默认计划的 code_root > <runDir>/workspace/code。 */
function _resolveExecutionCodeRoot(
  runDir: string,
  value: unknown,
  planPath?: string,
): string {
  const explicit = _optionalCodeRoot(value);
  if (explicit !== undefined) return explicit;
  const defaultPlanPath = join(runDir, EXECUTION_PLAN_PATH);
  const candidates: string[] = [];
  if (planPath !== undefined) candidates.push(planPath);
  // 指定计划缺少 code_root 时仍要回退到默认计划，而不是直接跳到 workspace/code。
  if (
    !candidates.some(
      (candidate) => resolve(candidate) === resolve(defaultPlanPath),
    )
  ) {
    candidates.push(defaultPlanPath);
  }
  for (const candidate of candidates) {
    if (!isFile(candidate)) continue;
    const plan = loadJson(candidate);
    const codeRoot = plan['code_root'];
    if (typeof codeRoot === 'string' && codeRoot.trim() !== '') {
      return resolve(runDir, codeRoot);
    }
  }
  return join(runDir, 'workspace', 'code');
}

function _loadExecutionPlan(
  runDir: string,
  value?: unknown,
): { plan: Obj; planPath: string } {
  const planPath =
    typeof value === 'string' && value.trim() !== ''
      ? resolve(runDir, value)
      : join(runDir, EXECUTION_PLAN_PATH);
  if (!isFile(planPath)) {
    throw new ValueError(`缺少 automation-plan-ir：${planPath}`);
  }
  const plan = loadJson(planPath);
  if (!Array.isArray(plan['items'])) {
    throw new ValueError(`automation-plan-ir 缺少 items 数组：${planPath}`);
  }
  return { plan, planPath };
}

function _parseMockResults(path: string): MockResultEntry[] {
  const data = _readJsonAny(path);
  let list: unknown[];
  if (Array.isArray(data)) {
    list = data;
  } else if (isDict(data) && Array.isArray(data['results'])) {
    list = data['results'] as unknown[];
  } else {
    throw new ValueError(
      `mock-results 必须是 JSON 数组或 {results:[...]}：${path}`,
    );
  }
  return list.filter(isDict) as unknown as MockResultEntry[];
}

function _statusCounts(results: unknown[]): Record<string, number> {
  const counts: Record<string, number> = {
    passed: 0,
    failed: 0,
    skipped: 0,
    error: 0,
    blocked: 0,
  };
  for (const result of results) {
    if (!isDict(result)) continue;
    const status = String(result['status'] ?? '');
    if (status in counts) counts[status] += 1;
  }
  return counts;
}

function _cmd_preflight_execution(args: Args): number {
  const runDir = String(args.run_dir);
  const provider = String(args.provider ?? 'pytest-local');
  try {
    const adapter = _buildExecutionAdapter(provider);
    const codeRoot = _resolveExecutionCodeRoot(runDir, args.code_root);
    const environmentProfilePath =
      args.env_profile === undefined || args.env_profile === null
        ? undefined
        : String(args.env_profile);
    const { reportPath, result } = preflightExecution({
      runDir,
      codeRoot,
      adapter,
      ...(environmentProfilePath !== undefined
        ? { environmentProfilePath }
        : {}),
    });

    if (args.json) {
      console.log(
        pyJsonDumps(
          {
            report_path: reportPath,
            provider: result.provider,
            status: result.status,
            blocking: result.blocking,
          },
          { indent: 2 },
        ),
      );
    } else {
      console.log(`预检：provider=${result.provider} status=${result.status}`);
      if (result.blocking.length > 0) {
        console.log(`阻断：${result.blocking.join(', ')}`);
      }
      console.log(reportPath);
    }
    return result.status === 'pass' ? 0 : 1;
  } catch (error) {
    console.error(`preflight-execution：${errText(error)}`);
    return 1;
  }
}

function _cmd_execute_automation(args: Args): number {
  const runDir = String(args.run_dir);
  // 默认 mock-pytest 只用于契约/门禁演示；真实执行必须显式 --provider pytest-local。
  const provider = String(args.provider ?? 'mock-pytest');
  try {
    const { plan, planPath } = _loadExecutionPlan(runDir, args.plan);
    const adapter = _buildExecutionAdapter(provider);
    const codeRoot = _resolveExecutionCodeRoot(
      runDir,
      args.code_root,
      planPath,
    );
    const environmentProfilePath =
      args.env_profile === undefined || args.env_profile === null
        ? undefined
        : String(args.env_profile);

    // 预检失败时 fail closed：不写执行报告，也不声称已执行。
    const preflight = preflightExecution({
      runDir,
      codeRoot,
      adapter,
      ...(environmentProfilePath !== undefined
        ? { environmentProfilePath }
        : {}),
    });
    if (preflight.result.status !== 'pass') {
      console.error('执行预检未通过，已停止（未写入执行报告）：');
      for (const blocker of preflight.result.blocking) {
        console.error(`  阻断：${blocker}`);
      }
      return 1;
    }

    let mockResults: MockResultEntry[] | undefined;
    if (provider === 'mock-pytest' && args.mock_results) {
      mockResults = _parseMockResults(String(args.mock_results));
    }
    const timeoutMs =
      args.timeout_ms === undefined ? undefined : Number(args.timeout_ms);
    const items = (plan['items'] as unknown[]).filter(
      isDict,
    ) as unknown as ExecutionPlanItem[];
    const planInput: { code_root?: string; items: ExecutionPlanItem[] } = {
      items,
    };
    if (typeof plan['code_root'] === 'string') {
      planInput.code_root = plan['code_root'];
    }

    const raw = adapter.execute({
      runDir,
      codeRoot,
      plan: planInput,
      ...(environmentProfilePath !== undefined
        ? { environmentProfilePath }
        : {}),
      ...(mockResults !== undefined ? { mockResults } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
    const { reportPath, report } = recordExecution({
      runDir,
      raw,
      planPath,
      append: args.append === true,
    });

    const runs = Array.isArray(report['runs'])
      ? (report['runs'] as unknown[])
      : [];
    const firstRun =
      runs.length > 0 && isDict(runs[0]) ? (runs[0] as Obj) : {};
    const results = Array.isArray(firstRun['results'])
      ? (firstRun['results'] as unknown[])
      : [];
    const counts = _statusCounts(results);

    if (args.json) {
      console.log(
        pyJsonDumps(
          {
            report_path: reportPath,
            preflight_report: preflight.reportPath,
            counts,
          },
          { indent: 2 },
        ),
      );
    } else {
      console.log(`执行已记录：${reportPath}`);
      console.log(
        `通过 ${counts['passed']}，失败 ${counts['failed']}，` +
          `跳过 ${counts['skipped']}，错误 ${counts['error']}，` +
          `阻断 ${counts['blocked']}`,
      );
      console.log(`预检报告：${preflight.reportPath}`);
    }
    return 0;
  } catch (error) {
    console.error(`execute-automation：${errText(error)}`);
    return 1;
  }
}

function _cmd_record_execution(args: Args): number {
  const runDir = String(args.run_dir);
  try {
    const data = _readJsonAny(String(args.raw));
    if (!isDict(data)) {
      throw new ValueError(`原始执行结果必须是 JSON 对象：${args.raw}`);
    }
    const { reportPath, report } = recordExecution({
      runDir,
      raw: data as unknown as RawExecutionResult,
      ...(args.plan !== undefined ? { planPath: String(args.plan) } : {}),
    });
    if (args.json) {
      console.log(
        pyJsonDumps(
          {
            report_path: reportPath,
            warnings: report['warnings'] ?? [],
          },
          { indent: 2 },
        ),
      );
    } else {
      console.log(reportPath);
    }
    return 0;
  } catch (error) {
    console.error(`record-execution：${errText(error)}`);
    return 1;
  }
}

function _cmd_verify_automation_baseline(args: Args): number {
  try {
    const result = verifyAutomationBaseline({
      baselineDir: String(args.baseline_dir),
      ...(args.target_root === undefined || args.target_root === null
        ? {}
        : { targetRoot: String(args.target_root) }),
    });
    if (args.json) {
      console.log(
        pyJsonDumps(
          {
            status: result.status,
            blockers: result.blockers,
            warnings: result.warnings,
            descriptor_path: result.descriptorPath,
          },
          { indent: 2 },
        ),
      );
    } else {
      console.log(`基线校验：${result.status}`);
      for (const blocker of result.blockers) console.log(`  阻断：${blocker}`);
      for (const warning of result.warnings) console.log(`  警告：${warning}`);
      if (result.descriptorPath !== null) {
        console.log(result.descriptorPath);
      }
    }
    return result.status === 'pass' ? 0 : 1;
  } catch (error) {
    console.error(`verify-automation-baseline：${errText(error)}`);
    return 1;
  }
}

/**
 * E-C-G3 的 mock 放行与 E-C-G5 同口径：`run.json.assurance_scope` 是权威值，
 * 只有显式 `contract` 允许 mock；`assurance`、缺失或非法值一律阻断。
 * `--allow-mock` 不得覆盖 assurance 运行。
 */
function _changeGateAllowMock(runDir: string): boolean {
  const runPath = join(runDir, 'run.json');
  if (!existsSync(runPath)) return false;
  let run: Obj;
  try {
    run = loadJson(runPath);
  } catch {
    return false;
  }
  return run['assurance_scope'] === 'contract';
}

function _cmd_check_automation_gate(args: Args): number {
  const runDir = String(args.run_dir);
  const gate = String(args.gate);
  let result: {
    status: string;
    blockers: string[];
    warnings: string[];
    input_hash?: string;
  };
  if (
    gate === 'E-C-G1' ||
    gate === 'E-C-G2' ||
    gate === 'E-C-G3' ||
    gate === 'E-C-G4' ||
    gate === 'E-C-G5'
  ) {
    if (args.baseline_dir === undefined) {
      console.error(`check-automation-gate：${gate} 需要 --baseline-dir`);
      return 2;
    }
    const changeOptions = {
      runDir,
      baselineDir: String(args.baseline_dir),
      ...(args.change_set !== undefined
        ? { changeSetPath: String(args.change_set) }
        : {}),
      allowMock:
        gate === 'E-C-G3'
          ? _changeGateAllowMock(runDir)
          : args.allow_mock === true,
      allowFlaky: args.allow_flaky === true,
    };
    result = checkAutomationChangeGate(
      gate as AutomationChangeGate,
      changeOptions,
    );
    // CLI 是 gates/<gate>.json 的唯一写入方：显式重算并落盘输入哈希，
    // E-C-G5 依赖它证明前置门禁链在通过后未发生输入漂移。
    result.input_hash = automationChangeGateInputHash(
      gate as AutomationChangeGate,
      changeOptions,
    ).hash;
  } else if (gate === 'E-G1') {
    result = checkAutomationDesignGate(runDir);
  } else if (gate === 'E-G2') {
    result = checkAutomationCodeGate(runDir);
  } else if (gate === 'E-G3') {
    result = checkExecutionGate(runDir, {
      allowMock: args.allow_mock === true,
      allowFlaky: args.allow_flaky === true,
    });
  } else if (gate === 'E-G4') {
    result = checkAutomationReviewGate(runDir);
  } else if (gate === 'E-G5') {
    result = checkAutomationPublishGate({
      runDir,
      gate,
      ...(args.baseline_dir !== undefined
        ? { baselineDir: String(args.baseline_dir) }
        : {}),
      ...(args.required_case_ids !== undefined
        ? {
            requiredCaseIds: String(args.required_case_ids)
              .split(',')
              .map((id) => id.trim())
              .filter((id) => id.length > 0),
          }
        : {}),
      ...(args.assurance_scope !== undefined
        ? {
            assuranceScope: String(args.assurance_scope) as
              | 'contract'
              | 'assurance',
          }
        : {}),
    });
  } else {
    console.error(`check-automation-gate：未知门禁 ${gate}`);
    return 2;
  }

  writeJsonAtomic(join(runDir, 'gates', `${gate}.json`), result);
  // 只有存在 run.json 时才登记门禁状态；最小运行目录仍可独立计算门禁。
  if (existsSync(join(runDir, 'run.json'))) {
    recordGate(runDir, gate, result.status);
  }

  if (args.json) {
    console.log(pyJsonDumps(result, { indent: 2 }));
  } else {
    console.log(`${gate}：${result.status}`);
    for (const blocker of result.blockers) console.log(`  阻断：${blocker}`);
    for (const warning of result.warnings) console.log(`  警告：${warning}`);
  }
  return result.status === 'pass' ? 0 : 1;
}

/**
 * 与 `checkAutomationReviewGate` 相同的输入哈希口径：优先读取产物声明的
 * `content_hash`，缺失或为空时回退到文件 sha256。任一必需产物缺失时返回
 * `null`，由调用方以退出码 1 表示无法生成评审输入。
 */
function _artifactHashForReview(
  runDir: string,
  name: string,
): { hash: string | null; path: string } {
  const path = join(runDir, 'artifacts', name);
  if (!isFile(path)) return { hash: null, path };
  let declared: unknown;
  try {
    declared = loadJson(path)['content_hash'];
  } catch {
    declared = undefined;
  }
  if (typeof declared === 'string' && declared.trim() !== '') {
    return { hash: declared, path };
  }
  return { hash: sha256File(path), path };
}

function _cmd_automation_review_input(args: Args): number {
  const runDir = resolve(String(args.run_dir));
  const plan = _artifactHashForReview(runDir, 'automation-plan-ir.json');
  const manifest = _artifactHashForReview(runDir, 'code-manifest.json');
  const execution = _artifactHashForReview(runDir, 'execution-report-ir.json');

  // 与 E-G4/E-G5 门禁复用同一份哈希口径，避免两套实现漂移。
  const reviewInput = automationReviewInputHash(runDir);

  const output = {
    run_dir: runDir,
    input_manifest_hash: reviewInput.hash,
    components: {
      code_manifest_hash: manifest.hash,
      execution_report_hash: execution.hash,
      plan_hash: plan.hash,
    },
    missing: reviewInput.missing,
  };

  if (args.json) {
    console.log(pyJsonDumps(output, { indent: 2 }));
  } else if (reviewInput.hash === null) {
    console.log(`评审输入缺失：${reviewInput.missing.join(', ')}`);
  } else {
    console.log(reviewInput.hash);
    for (const [label, hash] of Object.entries(output.components)) {
      console.log(`${label}: ${hash}`);
    }
  }
  return reviewInput.missing.length === 0 ? 0 : 1;
}

function _cmd_analyze_flakes(args: Args): number {
  try {
    const { reportPath, report } = analyzeExecutionFlakes({
      runDir: String(args.run_dir),
    });
    const summary = isDict(report['summary']) ? report['summary'] : {};
    if (args.json) {
      console.log(
        pyJsonDumps(
          { report_path: reportPath, summary, report },
          { indent: 2 },
        ),
      );
    } else {
      console.log(
        `flake 分析：共 ${summary['total'] ?? 0} 个用例，` +
          `flaky ${summary['flaky'] ?? 0} 个，` +
          `高风险 flaky ${summary['high_risk_flaky'] ?? 0} 个`,
      );
      console.log(reportPath);
    }
    return 0;
  } catch (error) {
    console.error(`analyze-flakes：${errText(error)}`);
    return 1;
  }
}

function _cmd_automation_change_set(args: Args): number {
  try {
    const { changeSetPath, changeSet } = buildAutomationChangeSet({
      baselineDir: String(args.baseline_dir),
      runDir: String(args.run_dir),
    });
    const cases = isDict(changeSet['cases']) ? changeSet['cases'] : {};
    const code = isDict(changeSet['code']) ? changeSet['code'] : {};
    const summary = isDict(changeSet['summary']) ? changeSet['summary'] : {};
    const warnings = Array.isArray(changeSet['warnings'])
      ? changeSet['warnings']
      : [];
    if (args.json) {
      console.log(
        pyJsonDumps(
          {
            change_set_path: changeSetPath,
            summary,
            cases,
            code,
            warnings,
            change_set: changeSet,
          },
          { indent: 2 },
        ),
      );
    } else {
      console.log(
        `自动化变更集：新增 ${summary['added'] ?? 0}，` +
          `移除 ${summary['removed'] ?? 0}，` +
          `变更 ${summary['changed'] ?? 0}，` +
          `未变 ${summary['unchanged'] ?? 0}`,
      );
      const affected = Array.isArray(code['affected']) ? code['affected'] : [];
      console.log(`受影响代码：${affected.length} 个`);
      for (const path of affected) console.log(`  ${String(path)}`);
      for (const warning of warnings) console.log(`  警告：${String(warning)}`);
      console.log(changeSetPath);
    }
    return 0;
  } catch (error) {
    console.error(`automation-change-set：${errText(error)}`);
    return 1;
  }
}

/** 把 0..1 的比例输出为整数百分比；非数值按 0 处理。 */
function _coveragePercent(value: unknown): string {
  const ratio =
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return `${Math.round(ratio * 100)}%`;
}

function _cmd_build_automation_coverage(args: Args): number {
  try {
    const { reportPath, report } = buildAutomationCoverage({
      runDir: String(args.run_dir),
    });
    const summary = isDict(report['summary']) ? report['summary'] : {};
    if (args.json) {
      console.log(
        pyJsonDumps(
          { report_path: reportPath, summary, report },
          { indent: 2 },
        ),
      );
    } else {
      console.log(reportPath);
      console.log(`覆盖义务：共 ${summary['total'] ?? 0} 条`);
      console.log(`设计覆盖：${_coveragePercent(summary['designed'])}`);
      console.log(`自动化：${_coveragePercent(summary['automated'])}`);
      console.log(`验证：${_coveragePercent(summary['verified'])}`);
    }
    return 0;
  } catch (error) {
    console.error(`build-automation-coverage：${errText(error)}`);
    return 1;
  }
}

/** 读取运行内产物记录的 `code_root`（相对 runDir）；缺失时返回 undefined。 */
function _artifactCodeRoot(
  runDir: string,
  artifactNames: string[],
): string | undefined {
  for (const name of artifactNames) {
    const path = join(runDir, 'artifacts', name);
    if (!existsSync(path)) continue;
    const artifact = loadJson(path);
    const codeRoot = artifact['code_root'];
    if (typeof codeRoot === 'string' && codeRoot.trim() !== '') {
      return resolve(runDir, codeRoot);
    }
  }
  return undefined;
}

/** 显式 `--code-root` 优先；否则沿用增量计划/自动化计划记录的 code_root。 */
function _incrementalCodeRoot(
  args: Args,
  runDir: string,
  artifactNames: string[],
): string | undefined {
  const explicit = _optionalCodeRoot(args.code_root);
  if (explicit !== undefined) return explicit;
  return _artifactCodeRoot(runDir, artifactNames);
}

function _cmd_plan_incremental_automation(args: Args): number {
  const runDir = String(args.run_dir);
  try {
    const result = planIncrementalAutomation({
      runDir,
      baselineDir: String(args.baseline_dir),
      changeSetPath: _optionalString(args.change_set),
      codeRoot: _incrementalCodeRoot(args, runDir, [
        'automation-plan-ir.json',
      ]),
    });

    if (args.json) {
      console.log(pyJsonDumps(result.plan, { indent: 2 }));
      return 0;
    }

    const summary = isDict(result.plan['summary']) ? result.plan['summary'] : {};
    console.log(
      `增量自动化计划：受影响 ${summary['affected_cases'] ?? 0} 个，` +
        `保留 ${summary['preserved_cases'] ?? 0} 个，` +
        `移除代码 ${summary['removed_code'] ?? 0} 个`,
    );
    console.log(result.planPath);
    return 0;
  } catch (error) {
    console.error(`plan-incremental-automation：${errText(error)}`);
    return 1;
  }
}

function _cmd_scaffold_incremental_automation(args: Args): number {
  const runDir = String(args.run_dir);
  try {
    const result = scaffoldIncrementalAutomation({
      runDir,
      baselineDir: String(args.baseline_dir),
      codeRoot: _incrementalCodeRoot(args, runDir, [
        'automation-plan-incremental-ir.json',
        'automation-plan-ir.json',
      ]),
    });

    if (args.json) {
      console.log(pyJsonDumps(result.manifest, { indent: 2 }));
      return 0;
    }

    console.log(
      `增量自动化骨架：更新 ${result.files.length} 个，移除 ${result.removed.length} 个`,
    );
    console.log(result.manifestPath);
    return 0;
  } catch (error) {
    console.error(`scaffold-incremental-automation：${errText(error)}`);
    return 1;
  }
}

function _cmd_import_environment_profile(args: Args): number {
  try {
    const result = importEnvironmentProfile({
      runDir: String(args.run_dir),
      projectId: String(args.project),
      file: String(args.file),
      taskId: args.task === undefined ? undefined : String(args.task),
      apply: !args.dry_run,
    });
    const profile = result.profile;
    const envTypes = Array.isArray(profile['env_types'])
      ? profile['env_types']
      : [];
    const testbeds = Array.isArray(profile['testbeds'])
      ? profile['testbeds']
      : [];
    const executors = Array.isArray(profile['executors'])
      ? profile['executors']
      : [];
    if (args.json) {
      console.log(
        pyJsonDumps(
          { profile_path: result.profilePath, profile },
          { indent: 2 },
        ),
      );
    } else {
      console.log(`环境配置：${result.profilePath}`);
      console.log(
        `env_types=${envTypes.length} testbeds=${testbeds.length} ` +
          `executors=${executors.length}`,
      );
    }
    return 0;
  } catch (error) {
    console.error(`import-environment-profile：${errText(error)}`);
    return 1;
  }
}

function _cmd_create_case_set_manifest(args: Args): number {
  try {
    const result = createCaseSetManifest({
      sourceRoot: String(args.source_root),
      sourceFormat:
        args.format === undefined
          ? undefined
          : (String(args.format) as CaseSetSourceFormat),
      apply: !args.dry_run,
    });
    if (args.json) {
      console.log(
        pyJsonDumps(
          { manifest_path: result.manifestPath, manifest: result.manifest },
          { indent: 2 },
        ),
      );
    } else {
      console.log(`用例集清单：${result.manifestPath}`);
      console.log(
        `source_format=${String(result.manifest['source_format'])} ` +
          `case_count=${String(result.manifest['case_count'])}`,
      );
    }
    return 0;
  } catch (error) {
    console.error(`create-case-set-manifest：${errText(error)}`);
    return 1;
  }
}

function _cmd_validate_case_set_manifest(args: Args): number {
  try {
    const result = validateCaseSetManifest(String(args.source_root));
    if (args.json) {
      console.log(pyJsonDumps(result, { indent: 2 }));
    } else {
      if (result.manifestPath !== null) {
        console.log(`清单：${result.manifestPath}`);
      }
      for (const error of result.errors) console.error(`error：${error}`);
      for (const warning of result.warnings) console.log(`warning：${warning}`);
      console.log(result.ok ? '用例集清单有效' : '用例集清单无效');
    }
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(`validate-case-set-manifest：${errText(error)}`);
    return 1;
  }
}

function _cmd_scaffold_keyword(args: Args): number {
  try {
    const result = scaffoldKeyword({
      runDir: String(args.run_dir),
      keywordId: String(args.keyword_id),
      keywordsRoot:
        args.keywords_root === undefined
          ? undefined
          : String(args.keywords_root),
      apply: !args.dry_run,
    });
    if (args.json) {
      console.log(
        pyJsonDumps(
          {
            keyword_path: result.keywordPath,
            keyword_ir_path: result.keywordIrPath,
            status: result.entry['status'] ?? null,
          },
          { indent: 2 },
        ),
      );
    } else {
      console.log(`关键字：${result.keywordPath}`);
      console.log(`keyword-ir：${result.keywordIrPath}`);
      console.log(`status=${String(result.entry['status'] ?? '')}`);
    }
    return 0;
  } catch (error) {
    console.error(`scaffold-keyword：${errText(error)}`);
    return 1;
  }
}

function _cmd_verify_keyword(args: Args): number {
  try {
    const result = verifyKeyword({
      runDir: String(args.run_dir),
      keywordId:
        args.keyword_id === undefined ? undefined : String(args.keyword_id),
      keywordsRoot:
        args.keywords_root === undefined
          ? undefined
          : String(args.keywords_root),
      apply: !args.dry_run,
      withExecution: args.with_execution === true,
    });
    const failed = result.results.some(
      (item) => item.status === 'failed' || item.status === 'missing',
    );
    if (args.json) {
      console.log(
        pyJsonDumps(
          { keyword_ir_path: result.keywordIrPath, results: result.results },
          { indent: 2 },
        ),
      );
    } else {
      console.log(`keyword-ir：${result.keywordIrPath}`);
      for (const item of result.results) {
        console.log(`${item.keyword_id}：${item.status} ${item.path}`);
        for (const error of item.errors) console.log(`  ${error}`);
      }
    }
    return failed ? 1 : 0;
  } catch (error) {
    console.error(`verify-keyword：${errText(error)}`);
    return 1;
  }
}

/* ------------------------------------------------------------------ */
/* argparse 复刻                                                       */
/* ------------------------------------------------------------------ */

interface CliOption {
  name: string;
  dest: string;
  kind: 'value' | 'int' | 'flag';
  aliases?: string[];
  required?: boolean;
  choices?: string[];
  default?: unknown;
  append?: boolean;
}

interface CliCommand {
  name: string;
  help: string;
  options: CliOption[];
  run: (args: Args) => number | Promise<number>;
}

function opt(name: string, extra: Partial<CliOption> = {}): CliOption {
  return {
    name,
    dest: extra.dest ?? name.replace(/-/g, '_'),
    kind: extra.kind ?? 'value',
    ...extra,
  };
}

function parseDecisionOptions(values: unknown): DecisionOption[] {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values)) {
    throw new ValueError('--option 必须是字符串');
  }
  return values.map((raw) => {
    const value = String(raw);
    const equals = value.indexOf('=');
    if (equals <= 0) {
      throw new ValueError(`--option 需要 id=label[:description]：${value}`);
    }
    const id = value.slice(0, equals);
    const rest = value.slice(equals + 1);
    const colon = rest.indexOf(':');
    return colon === -1
      ? { id, label: rest }
      : {
          id,
          label: rest.slice(0, colon),
          description: rest.slice(colon + 1),
        };
  });
}

function parseSourceRefs(values: unknown): Array<Record<string, unknown>> {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values)) {
    throw new ValueError('--source-ref 必须是 JSON 对象');
  }
  return values.map((raw) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(raw));
    } catch {
      throw new ValueError(`--source-ref 不是合法 JSON：${String(raw)}`);
    }
    if (!isDict(parsed)) {
      throw new ValueError('--source-ref 必须是 JSON 对象');
    }
    return parsed;
  });
}

function decisionErrorOutput(error: unknown, json: boolean): number {
  if (error instanceof DecisionError) {
    if (json) {
      console.log(
        pyJsonDumps(
          {
            ok: false,
            error: error.code,
            message: error.message,
            ...(error.decision ? { decision: error.decision } : {}),
          },
          { indent: 2 },
        ),
      );
    } else {
      console.error(error.message);
    }
    return 1;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (json) {
    console.log(
      pyJsonDumps({ ok: false, error: 'io_error', message }, { indent: 2 }),
    );
  } else {
    console.error(message);
  }
  return 1;
}

function _cmd_ask_decision(args: Args): number {
  try {
    const decision = askDecision(String(args.run_dir), {
      id: args.id ? String(args.id) : undefined,
      phase: String(args.phase),
      agent: args.agent ? String(args.agent) : null,
      kind: String(args.kind) as DecisionKind,
      question: String(args.question),
      context: args.context ? String(args.context) : null,
      options: parseDecisionOptions(args.option),
      allowCustom: args.allow_custom === true,
      blocking: args.blocking === true ? true : undefined,
      dedupeKey: args.dedupe_key ? String(args.dedupe_key) : null,
      sourceRefs: parseSourceRefs(args.source_ref),
      expiresAt: args.expires_at ? String(args.expires_at) : null,
    });
    if (args.json) {
      console.log(pyJsonDumps(decision, { indent: 2 }));
    } else {
      console.log(`决策已创建：${decision.decision_id}`);
      console.log(decision.question);
    }
    return 0;
  } catch (error) {
    return decisionErrorOutput(error, args.json === true);
  }
}

function _cmd_answer_decision(args: Args): number {
  try {
    const result = answerDecision(String(args.run_dir), String(args.id), {
      optionId: args.option_id !== undefined ? String(args.option_id) : null,
      custom: args.custom !== undefined ? String(args.custom) : null,
      via: String(args.via) as 'cli' | 'console',
      by: args.by ? String(args.by) : null,
      noNotify: args.no_notify === true,
    });
    if (args.json) {
      console.log(pyJsonDumps(result, { indent: 2 }));
    } else if (result.ok) {
      console.log(`决策已回答：${result.decision?.decision_id ?? ''}`);
    } else {
      console.error(result.message ?? result.error ?? '回答失败');
    }
    return result.ok ? 0 : 1;
  } catch (error) {
    return decisionErrorOutput(error, args.json === true);
  }
}

function _cmd_get_decision(args: Args): number {
  try {
    const decision = getDecision(String(args.run_dir), String(args.id));
    if (args.json) {
      console.log(pyJsonDumps(decision, { indent: 2 }));
    } else {
      console.log(`${decision.decision_id}: ${decision.status}`);
    }
    return 0;
  } catch (error) {
    return decisionErrorOutput(error, args.json === true);
  }
}

function _cmd_list_decisions(args: Args): number {
  try {
    const status = args.status
      ? (String(args.status) as DecisionStatus | 'all')
      : undefined;
    const result = listDecisions(String(args.run_dir), { status });
    if (args.json) {
      console.log(pyJsonDumps(result, { indent: 2 }));
    } else {
      for (const item of result.items) {
        console.log(`${item.decision_id} ${item.status} ${item.question}`);
      }
      for (const error of result.errors) {
        console.error(error);
      }
    }
    return 0;
  } catch (error) {
    return decisionErrorOutput(error, args.json === true);
  }
}

function _cmd_consume_decision(args: Args): number {
  try {
    const decision = consumeDecision(
      String(args.run_dir),
      String(args.id),
      args.by ? String(args.by) : null,
    );
    if (args.json) {
      console.log(pyJsonDumps(decision, { indent: 2 }));
    } else {
      console.log(`已消费：${decision.decision_id}`);
    }
    return 0;
  } catch (error) {
    return decisionErrorOutput(error, args.json === true);
  }
}

function _cmd_cancel_decision(args: Args): number {
  try {
    const decision = cancelDecision(
      String(args.run_dir),
      String(args.id),
      args.reason ? String(args.reason) : null,
    );
    if (args.json) {
      console.log(pyJsonDumps(decision, { indent: 2 }));
    } else {
      console.log(`已取消：${decision.decision_id}`);
    }
    return 0;
  } catch (error) {
    return decisionErrorOutput(error, args.json === true);
  }
}

function reviewErrorOutput(error: unknown, json: boolean): number {
  let code = 'io_error';
  let message = error instanceof Error ? error.message : String(error);
  let review: unknown;
  if (error instanceof ReviewError) {
    code = error.code;
    review = error.review;
  } else if (error instanceof ValueError) {
    code = 'invalid_request';
  }
  if (json) {
    console.log(
      pyJsonDumps(
        { ok: false, error: code, message, ...(review ? { review } : {}) },
        { indent: 2 },
      ),
    );
  } else {
    console.error(`${code}：${message}`);
  }
  return 1;
}

function reviewStage(value: unknown): HitlStage {
  const stage = String(value) as HitlStage;
  if (!HITL_STAGES.includes(stage)) {
    throw new ReviewError('invalid_stage', `未知阶段：${String(value)}`);
  }
  return stage;
}

function splitItems(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const items = String(raw)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function _cmd_open_review(args: Args): number {
  try {
    const input: { stage: HitlStage; phase?: string } = {
      stage: reviewStage(args.stage),
    };
    if (args.phase !== undefined) input.phase = String(args.phase);
    const result = openReview(String(args.run_dir), input);
    if (args.json) {
      console.log(
        pyJsonDumps(
          { ok: true, created: result.created, review: result.review },
          { indent: 2 },
        ),
      );
    } else {
      console.log(
        `${result.created ? '已打开' : '已存在'}评审：` +
          `${result.review.review_id}（${result.review.status}）`,
      );
    }
    return 0;
  } catch (error) {
    return reviewErrorOutput(error, args.json === true);
  }
}

function _cmd_get_review(args: Args): number {
  try {
    const hasId = args.id !== undefined;
    const hasStage = args.stage !== undefined;
    if (hasId === hasStage) {
      throw new ReviewError('invalid_request', '必须且只能提供 --id 或 --stage');
    }
    const view = getReview(
      String(args.run_dir),
      hasId
        ? { id: String(args.id) }
        : { stage: reviewStage(args.stage) },
    );
    if (args.json) {
      console.log(pyJsonDumps(view, { indent: 2 }));
    } else {
      console.log(`${view.review_id} ${view.status}`);
    }
    return 0;
  } catch (error) {
    return reviewErrorOutput(error, args.json === true);
  }
}

function _cmd_list_reviews(args: Args): number {
  try {
    const result = listReviews(String(args.run_dir), {
      stage: args.stage !== undefined ? reviewStage(args.stage) : undefined,
      status: args.status !== undefined ? (String(args.status) as any) : undefined,
      allRounds: args.all_rounds === true,
    });
    if (args.json) {
      console.log(pyJsonDumps(result, { indent: 2 }));
    } else {
      for (const item of result.items) {
        console.log(
          `${item.review_id} ${item.stage} ${item.status} ` +
            `round=${item.round} marks=${item.marks.length}`,
        );
      }
      for (const error of result.errors) console.error(error);
    }
    return 0;
  } catch (error) {
    return reviewErrorOutput(error, args.json === true);
  }
}

function _cmd_mark_review_item(args: Args): number {
  try {
    const record = markReviewItem(String(args.run_dir), String(args.id), {
      itemId: String(args.item),
      note: String(args.note),
      suggestion:
        args.suggestion !== undefined ? String(args.suggestion) : null,
      by: args.by !== undefined ? String(args.by) : null,
    });
    if (args.json) {
      console.log(pyJsonDumps(record, { indent: 2 }));
    } else {
      console.log(`已标记 ${String(args.item)}（共 ${record.marks.length} 条）`);
    }
    return 0;
  } catch (error) {
    return reviewErrorOutput(error, args.json === true);
  }
}

function _cmd_unmark_review_item(args: Args): number {
  try {
    const record = unmarkReviewItem(
      String(args.run_dir),
      String(args.id),
      String(args.item),
    );
    if (args.json) {
      console.log(pyJsonDumps(record, { indent: 2 }));
    } else {
      console.log(`已取消标记 ${String(args.item)}`);
    }
    return 0;
  } catch (error) {
    return reviewErrorOutput(error, args.json === true);
  }
}

function _cmd_submit_review(args: Args): number {
  try {
    const result = submitReview(String(args.run_dir), String(args.id), {
      by: args.by !== undefined ? String(args.by) : null,
      noNotify: args.no_notify === true,
    });
    if (args.json) {
      console.log(
        pyJsonDumps(
          { ok: result.ok, review: result.review, notified: result.notified },
          { indent: 2 },
        ),
      );
    } else {
      console.log(`已提交评审：${result.review.status}`);
    }
    return 0;
  } catch (error) {
    return reviewErrorOutput(error, args.json === true);
  }
}

function _cmd_reopen_review(args: Args): number {
  try {
    const record = reopenReview(String(args.run_dir), String(args.id), {
      items: splitItems(args.items),
    });
    if (args.json) {
      console.log(pyJsonDumps(record, { indent: 2 }));
    } else {
      console.log(`已重开评审：${record.review_id}（第 ${record.round} 轮）`);
    }
    return 0;
  } catch (error) {
    return reviewErrorOutput(error, args.json === true);
  }
}

function _cmd_check_review(args: Args): number {
  try {
    const result = checkReview(String(args.run_dir), reviewStage(args.stage));
    if (args.json) {
      console.log(pyJsonDumps(result, { indent: 2 }));
    } else {
      console.log(
        result.ok ? '评审检查通过' : `${result.error ?? 'blocked'}：` +
          `${result.blockers.join('；')}`,
      );
    }
    return result.ok || !result.required ? 0 : 1;
  } catch (error) {
    return reviewErrorOutput(error, args.json === true);
  }
}

function _cmd_cancel_review(args: Args): number {
  try {
    const record = cancelReview(
      String(args.run_dir),
      String(args.id),
      args.reason !== undefined ? String(args.reason) : null,
    );
    if (args.json) {
      console.log(pyJsonDumps(record, { indent: 2 }));
    } else {
      console.log(`已取消评审：${record.review_id}`);
    }
    return 0;
  } catch (error) {
    return reviewErrorOutput(error, args.json === true);
  }
}

function _cmd_get_hitl(args: Args): number {
  try {
    const result = loadWorkspaceHitl(String(args.root));
    if (args.json) {
      console.log(pyJsonDumps(result, { indent: 2 }));
    } else {
      console.log(
        `requirement=${result.config.requirement} ` +
          `strategy=${result.config.strategy} ` +
          `test_points=${result.config.test_points} ` +
          `cases=${result.config.cases}`,
      );
    }
    return 0;
  } catch (error) {
    return reviewErrorOutput(error, args.json === true);
  }
}

function parseHitlStages(raw: unknown): HitlStage[] {
  if (raw === undefined || raw === null || String(raw).trim() === '') return [];
  const stages: HitlStage[] = [];
  for (const part of String(raw).split(',')) {
    const value = part.trim();
    if (!value) continue;
    stages.push(reviewStage(value));
  }
  return stages;
}

function _cmd_set_hitl(args: Args): number {
  try {
    const enable = parseHitlStages(args.enable);
    const disable = parseHitlStages(args.disable);
    if (enable.length === 0 && disable.length === 0) {
      throw new ReviewError(
        'invalid_request',
        '必须至少提供 --enable 或 --disable',
      );
    }
    const enabled = new Set(enable);
    for (const stage of disable) {
      if (enabled.has(stage)) {
        throw new ReviewError(
          'invalid_request',
          `阶段 ${stage} 不能同时 enable 和 disable`,
        );
      }
    }
    const updates: Partial<HitlConfig> = {};
    for (const stage of enable) updates[stage] = true;
    for (const stage of disable) updates[stage] = false;
    const config = saveWorkspaceHitl(String(args.root), updates);
    if (args.json) {
      console.log(pyJsonDumps({ config }, { indent: 2 }));
    } else {
      console.log(
        `requirement=${config.requirement} strategy=${config.strategy} ` +
          `test_points=${config.test_points} cases=${config.cases}`,
      );
    }
    return 0;
  } catch (error) {
    return reviewErrorOutput(error, args.json === true);
  }
}

async function _cmd_wait_for_event(args: Args): Promise<number> {
  const runDir = String(args.run_dir);
  const timeoutSeconds = Number(args.timeout ?? 3600);
  const pollMs = Number(args.poll_ms ?? 1000);
  if (
    !Number.isFinite(timeoutSeconds) ||
    timeoutSeconds <= 0 ||
    !Number.isFinite(pollMs) ||
    pollMs <= 0
  ) {
    console.error('wait-for-event：--timeout 和 --poll-ms 必须是正数');
    return 2;
  }
  const result = await waitForEvent({
    runDir,
    event: String(args.event),
    ...(args.waiver_id !== undefined
      ? { waiverId: String(args.waiver_id) }
      : {}),
    timeoutMs: timeoutSeconds * 1000,
    pollMs,
  });
  if (args.json) {
    console.log(pyJsonDumps(result, { indent: 2 }));
  } else if (result.status === 'matched') {
    console.log(`matched: ${String(result.event.event)}`);
  } else {
    console.log('timeout');
  }
  return result.status === 'matched' ? 0 : 2;
}

async function _cmd_wait_for_decisions(args: Args): Promise<number> {
  const runDir = String(args.run_dir);
  const ids = String(args.ids ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (ids.length === 0) {
    console.error('wait-for-decisions：--ids 至少需要一个决策 ID');
    return 2;
  }
  const timeoutSeconds = Number(args.timeout ?? 3600);
  const pollMs = Number(args.poll_ms ?? 1000);
  if (
    !Number.isFinite(timeoutSeconds) ||
    timeoutSeconds <= 0 ||
    !Number.isFinite(pollMs) ||
    pollMs <= 0
  ) {
    console.error('wait-for-decisions：--timeout 和 --poll-ms 必须是正数');
    return 2;
  }
  try {
    const result = await waitForDecisions({
      runDir,
      ids,
      timeoutMs: timeoutSeconds * 1000,
      pollMs,
    });
    if (args.json) {
      console.log(pyJsonDumps(result, { indent: 2 }));
    } else if (result.status === 'resolved') {
      console.log(
        `resolved: ${result.decisions
          .map((item) => `${item.decision_id}=${item.status}`)
          .join(' ')}`,
      );
    } else {
      console.log('timeout');
    }
    return result.status === 'resolved' ? 0 : 2;
  } catch (error) {
    console.error(`wait-for-decisions：${errText(error)}`);
    return 1;
  }
}

async function _cmd_wait_for_gate(args: Args): Promise<number> {
  const runDir = String(args.run_dir);
  const timeoutSeconds = Number(args.timeout ?? 3600);
  const pollMs = Number(args.poll_ms ?? 1000);
  if (
    !Number.isFinite(timeoutSeconds) ||
    timeoutSeconds <= 0 ||
    !Number.isFinite(pollMs) ||
    pollMs <= 0
  ) {
    console.error('wait-for-gate：--timeout 和 --poll-ms 必须是正数');
    return 2;
  }
  const result = await waitForGate({
    runDir,
    gate: String(args.gate),
    expect: String(args.expect ?? 'pass'),
    timeoutMs: timeoutSeconds * 1000,
    pollMs,
  });
  if (args.json) {
    console.log(pyJsonDumps(result, { indent: 2 }));
  } else if (result.status === 'matched') {
    console.log(`matched: ${String(result.gate.status)}`);
  } else {
    console.log('timeout');
  }
  return result.status === 'matched' ? 0 : 2;
}

const REVIEW_STAGE_CHOICES = [...HITL_STAGES];
const REVIEW_STATUS_CHOICES = [
  'open',
  'changes_requested',
  'approved',
  'cancelled',
  'all',
];

const EVENT_CHOICES = [...EVENT_KINDS].sort();

const COMMANDS: CliCommand[] = [
  {
    name: 'init-run',
    help: '创建运行目录',
    run: _cmd_init_run,
    options: [
      opt('root', { default: '.atd' }),
      opt('project', { required: true }),
      opt('run-id'),
      opt('doc', { append: true, required: true }),
      opt('dag', { choices: ['first-design', 'change'], default: 'first-design' }),
      opt('automation', { choices: ['off', 'auto', 'full'], default: 'off' }),
      opt('automation-scope', {
        choices: ['full', 'incremental'],
        default: 'full',
      }),
      opt('assurance-scope', {
        choices: ['contract', 'assurance'],
        default: 'assurance',
      }),
    ],
  },
  {
    name: 'set-automation-profile',
    help: '设置/更新 run.json 的 capability_profile.automation',
    run: _cmd_set_automation_profile,
    options: [
      opt('run-dir', { required: true }),
      opt('enabled', { required: true, choices: ['true', 'false'] }),
      opt('scope', { choices: ['full', 'incremental'], default: 'full' }),
      opt('scenes', { append: true }),
      opt('execution-adapter', { default: 'pytest-local' }),
      opt('force', { kind: 'flag' }),
      opt('reason'),
    ],
  },
  {
    name: 'set-assurance-scope',
    help: '设置既有 run.json 的 assurance_scope（contract|assurance）',
    run: _cmd_set_assurance_scope,
    options: [
      opt('run-dir', { required: true }),
      opt('scope', { required: true, choices: ['contract', 'assurance'] }),
      opt('force', { kind: 'flag' }),
      opt('reason'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'plan-workflow',
    help: '生成统一入口的工作流计划',
    run: _cmd_plan_workflow,
    options: [
      opt('project', { required: true }),
      opt('doc', { append: true }),
      opt('root', { default: '.atd' }),
      opt('baseline-dir'),
      opt('existing-run'),
      opt('automation', { choices: ['off', 'auto', 'full'], default: 'auto' }),
      opt('intent', { choices: ['auto', 'design', 'change', 'automation'], default: 'auto' }),
      opt('out'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'import-cases',
    help: '把 Case YAML v2 导入为 test-case-ir',
    run: _cmd_import_cases,
    options: [
      opt('source', { required: true }),
      opt('run-dir', { required: true }),
      opt('project', { required: true }),
      opt('task'),
      opt('dry-run', { kind: 'flag' }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'export-cases',
    help: '把 test-case-ir 导出为 Case YAML v2',
    run: _cmd_export_cases,
    options: [
      opt('ir', { required: true }),
      opt('out', { required: true }),
    ],
  },
  {
    name: 'map-legacy-cases',
    help: '用显式映射文件补全 legacy 用例的追溯字段',
    run: _cmd_map_legacy_cases,
    options: [
      opt('run-dir', { required: true }),
      opt('mapping', { required: true }),
      opt('apply', { kind: 'flag' }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'validate',
    help: '校验产物',
    run: _cmd_validate,
    options: [opt('artifact'), opt('schema'), opt('run-dir')],
  },
  {
    name: 'build-traceability',
    help: '构建可追溯性图',
    run: _cmd_build_traceability,
    options: [opt('run-dir', { required: true })],
  },
  {
    name: 'check-gate',
    help: '运行质量门禁',
    run: _cmd_check_gate,
    options: [
      opt('gate', {
        required: true,
        choices: ['G1', 'G2', 'G3', 'G4', 'G5', 'C-G1', 'C-G4'],
      }),
      opt('run-dir', { required: true }),
    ],
  },
  {
    name: 'render-doc',
    help: '渲染设计或自动化报告',
    run: _cmd_render_doc,
    options: [
      opt('run-dir', { required: true }),
      opt('kind', {
        choices: ['design', 'automation'],
        default: 'design',
      }),
      opt('baseline-dir'),
    ],
  },
  {
    name: 'derive-obligations',
    help: '从来源 IR 生成覆盖义务台账',
    run: _cmd_derive_obligations,
    options: [
      opt('run-dir', { required: true }),
      opt('catalog'),
      opt('out'),
    ],
  },
  {
    name: 'merge-risk-obligations',
    help: 'A7 后合并 Risk IR，抬升风险层并补充高风险义务',
    run: _cmd_merge_risk_obligations,
    options: [opt('run-dir', { required: true }), opt('catalog')],
  },
  {
    name: 'check-coverage',
    help: '调和覆盖义务并计算覆盖指标',
    run: _cmd_check_coverage,
    options: [
      opt('run-dir', { required: true }),
      opt('json', { kind: 'flag' }),
      opt('out'),
      opt('allow-uncovered', {
        kind: 'flag',
        aliases: ['pre-design'],
        dest: 'allow_uncovered',
      }),
    ],
  },
  {
    name: 'revalidate-coverage',
    help: '变更流水线：从基线引入台账后重验证覆盖义务',
    run: _cmd_revalidate_coverage,
    options: [
      opt('run-dir', { required: true }),
      opt('baseline-dir'),
      opt('json', { kind: 'flag' }),
      opt('out'),
      opt('allow-uncovered', {
        kind: 'flag',
        aliases: ['pre-design'],
        dest: 'allow_uncovered',
      }),
    ],
  },
  {
    name: 'wait-for-event',
    help: '等待运行审计日志中出现指定事件（只读）',
    run: _cmd_wait_for_event,
    options: [
      opt('run-dir', { required: true }),
      opt('event', { required: true }),
      opt('waiver-id'),
      opt('timeout', { kind: 'int', default: 3600 }),
      opt('poll-ms', { kind: 'int', default: 1000 }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'wait-for-decisions',
    help: '等待指定的决策全部回答/取消/过期（只读）',
    run: _cmd_wait_for_decisions,
    options: [
      opt('run-dir', { required: true }),
      opt('ids', { required: true }),
      opt('timeout', { kind: 'int', default: 3600 }),
      opt('poll-ms', { kind: 'int', default: 1000 }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'wait-for-gate',
    help: '等待门禁文件达到指定状态（只读）',
    run: _cmd_wait_for_gate,
    options: [
      opt('run-dir', { required: true }),
      opt('gate', {
        required: true,
        choices: ['G1', 'G2', 'G3', 'G4', 'G5', 'C-G1', 'C-G4'],
      }),
      opt('expect', { default: 'pass' }),
      opt('timeout', { kind: 'int', default: 3600 }),
      opt('poll-ms', { kind: 'int', default: 1000 }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'approve-waiver',
    help: '在独立操作员进程签署覆盖豁免（需要 ATD_LEDGER_KEY）',
    run: _cmd_approve_waiver,
    options: [
      opt('run-dir', { required: true }),
      opt('input', { required: true }),
      opt('out'),
      opt('operator'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'review-obligations',
    help: '把评审员独立推导的义务并入台账',
    run: _cmd_review_obligations,
    options: [opt('run-dir', { required: true }), opt('input', { required: true })],
  },
  {
    name: 'sanitize-review-input',
    help: '生成独立评审的净化输入目录与清单',
    run: _cmd_sanitize_review_input,
    options: [opt('run-dir', { required: true }), opt('out'), opt('catalog')],
  },
  {
    name: 'plan',
    help: '计算下一批 DAG 任务',
    run: _cmd_plan,
    options: [
      opt('run-dir', { required: true }),
      opt('max-parallel', { kind: 'int', default: 4 }),
    ],
  },
  {
    name: 'update-phase',
    help: '记录阶段状态迁移',
    run: _cmd_update_phase,
    options: [
      opt('run-dir', { required: true }),
      opt('phase', { required: true }),
      opt('status', {
        required: true,
        choices: ['pending', 'running', 'passed', 'failed', 'skipped'],
      }),
      opt('agent'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'update-module',
    help: '记录模块进度',
    run: _cmd_update_module,
    options: [
      opt('run-dir', { required: true }),
      opt('phase', { required: true }),
      opt('module', { required: true }),
      opt('status', { required: true, choices: ['running', 'passed', 'failed'] }),
      opt('agent'),
    ],
  },
  {
    name: 'emit-event',
    help: '追加结构化进度事件',
    run: _cmd_emit_event,
    options: [
      opt('run-dir', { required: true }),
      opt('event', { required: true, choices: EVENT_CHOICES }),
      opt('phase', { required: true }),
      opt('agent'),
      opt('module'),
      opt('status'),
      opt('message'),
      opt('artifact'),
    ],
  },
  {
    name: 'run-status',
    help: '输出运行进度摘要',
    run: _cmd_run_status,
    options: [opt('run-dir', { required: true }), opt('json', { kind: 'flag' })],
  },
  {
    name: 'complete-run',
    help: '按阶段与门禁判定并记录运行完成态',
    run: _cmd_complete_run,
    options: [opt('run-dir', { required: true }), opt('json', { kind: 'flag' })],
  },
  {
    name: 'run-status-batch',
    help: '批量输出运行信号索引（只读）',
    run: _cmd_run_status_batch,
    options: [opt('root', { required: true }), opt('json', { kind: 'flag' })],
  },
  {
    name: 'run-card',
    help: '输出对话进度卡',
    run: _cmd_run_card,
    options: [opt('run-dir', { required: true }), opt('json', { kind: 'flag' })],
  },
  {
    name: 'run-timing',
    help: '汇总运行各阶段与模块的墙钟耗时',
    run: _cmd_run_timing,
    options: [opt('run-dir', { required: true }), opt('json', { kind: 'flag' })],
  },
  {
    name: 'ask-decision',
    help: '创建一条人工决策记录',
    run: _cmd_ask_decision,
    options: [
      opt('run-dir', { required: true }),
      opt('id'),
      opt('phase', { required: true }),
      opt('kind', {
        required: true,
        choices: ['clarify', 'choose', 'confirm'],
      }),
      opt('question', { required: true }),
      opt('context'),
      opt('option', { append: true }),
      opt('allow-custom', { kind: 'flag' }),
      opt('blocking', { kind: 'flag' }),
      opt('expires-at'),
      opt('source-ref', { append: true }),
      opt('dedupe-key'),
      opt('agent'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'answer-decision',
    help: '回答一条决策（先答先赢）',
    run: _cmd_answer_decision,
    options: [
      opt('run-dir', { required: true }),
      opt('id', { required: true }),
      opt('option-id'),
      opt('custom'),
      opt('via', { required: true, choices: ['cli', 'console'] }),
      opt('by'),
      opt('json', { kind: 'flag' }),
      opt('no-notify', { kind: 'flag' }),
    ],
  },
  {
    name: 'get-decision',
    help: '读取一条决策',
    run: _cmd_get_decision,
    options: [
      opt('run-dir', { required: true }),
      opt('id', { required: true }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'list-decisions',
    help: '列出决策',
    run: _cmd_list_decisions,
    options: [
      opt('run-dir', { required: true }),
      opt('status', {
        choices: ['open', 'answered', 'expired', 'cancelled', 'all'],
      }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'consume-decision',
    help: '标记一条已回答决策已被读取',
    run: _cmd_consume_decision,
    options: [
      opt('run-dir', { required: true }),
      opt('id', { required: true }),
      opt('by'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'cancel-decision',
    help: '取消一条 open/expired 决策',
    run: _cmd_cancel_decision,
    options: [
      opt('run-dir', { required: true }),
      opt('id', { required: true }),
      opt('reason'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'open-review',
    help: '打开一个阶段的评审',
    run: _cmd_open_review,
    options: [
      opt('run-dir', { required: true }),
      opt('stage', { required: true, choices: REVIEW_STAGE_CHOICES }),
      opt('phase'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'get-review',
    help: '读取一条评审或某阶段的当前评审',
    run: _cmd_get_review,
    options: [
      opt('run-dir', { required: true }),
      opt('id'),
      opt('stage', { choices: REVIEW_STAGE_CHOICES }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'list-reviews',
    help: '列出评审轮次',
    run: _cmd_list_reviews,
    options: [
      opt('run-dir', { required: true }),
      opt('stage', { choices: REVIEW_STAGE_CHOICES }),
      opt('status', { choices: REVIEW_STATUS_CHOICES }),
      opt('all-rounds', { kind: 'flag' }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'mark-review-item',
    help: '把评审条目标记为有问题',
    run: _cmd_mark_review_item,
    options: [
      opt('run-dir', { required: true }),
      opt('id', { required: true }),
      opt('item', { required: true }),
      opt('note', { required: true }),
      opt('suggestion'),
      opt('by'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'unmark-review-item',
    help: '取消评审条目的问题标记',
    run: _cmd_unmark_review_item,
    options: [
      opt('run-dir', { required: true }),
      opt('id', { required: true }),
      opt('item', { required: true }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'submit-review',
    help: '提交评审（零问题通过，有问题请求返工）',
    run: _cmd_submit_review,
    options: [
      opt('run-dir', { required: true }),
      opt('id', { required: true }),
      opt('by'),
      opt('json', { kind: 'flag' }),
      opt('no-notify', { kind: 'flag' }),
    ],
  },
  {
    name: 'reopen-review',
    help: '返工后打开新一轮评审',
    run: _cmd_reopen_review,
    options: [
      opt('run-dir', { required: true }),
      opt('id', { required: true }),
      opt('items'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'check-review',
    help: '检查某阶段的评审判定',
    run: _cmd_check_review,
    options: [
      opt('run-dir', { required: true }),
      opt('stage', { required: true, choices: REVIEW_STAGE_CHOICES }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'cancel-review',
    help: '取消一条未完成的评审',
    run: _cmd_cancel_review,
    options: [
      opt('run-dir', { required: true }),
      opt('id', { required: true }),
      opt('reason'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'get-hitl',
    help: '读取工作空间人工评审配置',
    run: _cmd_get_hitl,
    options: [
      opt('root', { required: true }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'set-hitl',
    help: '修改工作空间人工评审配置',
    run: _cmd_set_hitl,
    options: [
      opt('root', { required: true }),
      opt('enable'),
      opt('disable'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'group-modules',
    help: '按模块对测试点分组',
    run: _cmd_group_modules,
    options: [opt('run-dir', { required: true })],
  },
  {
    name: 'partition-obligations',
    help: '按覆盖义务生成并行分片',
    run: _cmd_partition_obligations,
    options: [
      opt('run-dir', { required: true }),
      opt('max-shards', { default: '4' }),
      opt('out'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'partition-test-points',
    help: '按模块和测试点块生成并行分片',
    run: _cmd_partition_test_points,
    options: [
      opt('run-dir', { required: true }),
      opt('max-shards', { default: '4' }),
      opt('chunk-size', { default: '12' }),
      opt('out'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'merge-test-points',
    help: '合并各分片的测试点产物',
    run: _cmd_merge_test_points,
    options: [opt('run-dir', { required: true }), opt('json', { kind: 'flag' })],
  },
  {
    name: 'merge-cases',
    help: '合并各模块的用例产物',
    run: _cmd_merge_cases,
    options: [opt('run-dir', { required: true })],
  },
  {
    name: 'enqueue-task',
    help: '把任务信封加入阶段文件队列',
    run: _cmd_enqueue_task,
    options: [
      opt('run-dir', { required: true }),
      opt('stage', { required: true }),
      opt('input', { required: true }),
    ],
  },
  {
    name: 'claim-task',
    help: 'CAS 认领一个 pending 任务',
    run: _cmd_claim_task,
    options: [
      opt('run-dir', { required: true }),
      opt('stage', { required: true }),
      opt('worker', { required: true }),
      opt('lease-ms', { kind: 'int', required: true }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'complete-task',
    help: '完成一个已认领任务并追加结果信封',
    run: _cmd_complete_task,
    options: [
      opt('run-dir', { required: true }),
      opt('stage', { required: true }),
      opt('id', { required: true }),
      opt('result', { required: true }),
    ],
  },
  {
    name: 'fail-task',
    help: '失败一个已认领任务（重试或进入死信）',
    run: _cmd_fail_task,
    options: [
      opt('run-dir', { required: true }),
      opt('stage', { required: true }),
      opt('id', { required: true }),
      opt('error', { required: true }),
      opt('max-attempts', { kind: 'int', required: true }),
    ],
  },
  {
    name: 'list-tasks',
    help: '按状态列出阶段队列任务',
    run: _cmd_list_tasks,
    options: [
      opt('run-dir', { required: true }),
      opt('stage', { required: true }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'reduce-stage',
    help: '按预期任务集合归约阶段状态',
    run: _cmd_reduce_stage,
    options: [
      opt('run-dir', { required: true }),
      opt('stage', { required: true }),
      opt('expected', { required: true }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'change-set',
    help: '根据基线/候选映射构建变更集',
    run: _cmd_change_set,
    options: [
      opt('base', { required: true }),
      opt('candidate', { required: true }),
      opt('impact', { required: true }),
      opt('out', { required: true }),
      opt('run-dir'),
      opt('base-version', { default: 'V1' }),
      opt('target-version', { default: 'V2' }),
    ],
  },
  {
    name: 'merge-incremental',
    help: '把基线用例与增量变更合并',
    run: _cmd_merge_incremental,
    options: [
      opt('baseline-dir', { required: true }),
      opt('run-dir', { required: true }),
    ],
  },
  {
    name: 'change-set-from-run',
    help: '根据基线和合并后的用例构建变更集',
    run: _cmd_change_set_from_run,
    options: [
      opt('baseline-dir', { required: true }),
      opt('run-dir', { required: true }),
      opt('impact', { required: true }),
      opt('out', { required: true }),
      opt('base-version', { default: 'V1' }),
      opt('target-version', { default: 'V2' }),
    ],
  },
  {
    name: 'change-plan',
    help: '把受影响资产按模块组织成工作项',
    run: _cmd_change_plan,
    options: [
      opt('run-dir', { required: true }),
      opt('impact', { required: true }),
      opt('out', { required: true }),
    ],
  },
  {
    name: 'doc-diff',
    help: '构建确定性文档差异 IR',
    run: _cmd_doc_diff,
    options: [
      opt('old', { required: true }),
      opt('new', { required: true }),
      opt('out', { required: true }),
      opt('document-id', { required: true }),
      opt('old-version', { required: true }),
      opt('new-version', { required: true }),
      opt('run-dir'),
    ],
  },
  {
    name: 'impact',
    help: '构建确定性影响 IR',
    run: _cmd_impact,
    options: [
      opt('run-dir', { required: true }),
      opt('change', { required: true }),
      opt('out', { required: true }),
    ],
  },
  {
    name: 'verify-regression',
    help: '验证未受影响的用例保持不变',
    run: _cmd_verify_regression,
    options: [
      opt('baseline-dir', { required: true }),
      opt('run-dir', { required: true }),
      opt('change-set', { required: true }),
      opt('out', { required: true }),
    ],
  },
  {
    name: 'parse-docs',
    help: '构建 Document IR 或 Interface IR',
    run: _cmd_parse_docs,
    options: [
      opt('run-dir', { required: true }),
      opt('doc', { required: true }),
      opt('document-id', { required: true }),
      opt('version', { required: true }),
      opt('format', {
        choices: ['auto', 'markdown', 'text', 'openapi', 'pdf', 'docx', 'xlsx'],
        default: 'auto',
      }),
      opt('redact', {
        choices: ['auto', 'none', 'secrets', 'pii', 'all'],
        default: 'auto',
      }),
      opt('redaction-patterns'),
      opt('block-on-redactions', { kind: 'flag' }),
      opt('out'),
    ],
  },
  {
    name: 'select-rules',
    help: '选择适用规则',
    run: _cmd_select_rules,
    options: [
      opt('rules-root', { append: true }),
      opt('scope', { append: true }),
      opt('facts', { append: true }),
      opt('report'),
      opt('out'),
    ],
  },
  {
    name: 'select-methods',
    help: '根据需求信号选择测试设计方法',
    run: _cmd_select_methods,
    options: [opt('run-dir', { required: true }), opt('catalog'), opt('out')],
  },
  {
    name: 'check-rules',
    help: '运行可机器检查的规则校验',
    run: _cmd_check_rules,
    options: [
      opt('run-dir', { required: true }),
      opt('rules-root', { append: true }),
      opt('scope', { append: true }),
      opt('facts', { append: true }),
    ],
  },
  {
    name: 'publish-baseline',
    help: '发布不可变基线',
    run: _cmd_publish_baseline,
    options: [
      opt('run-dir', { required: true }),
      opt('baseline-dir', { required: true }),
    ],
  },
  {
    name: 'seal-automation-baseline',
    help: '封存自动化基线（要求 E-G5 或 E-C-G5 通过）',
    run: _cmd_seal_automation_baseline,
    options: [
      opt('run-dir', { required: true }),
      opt('baseline-dir', { required: true }),
      opt('gate', { choices: ['E-G5', 'E-C-G5'] }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'publish-automation-code',
    help: '按封存基线把自动化代码复制到目标根（仅复制，不做 git 提交）',
    run: _cmd_publish_automation_code,
    options: [
      opt('run-dir', { required: true }),
      opt('baseline-dir', { required: true }),
      opt('target-root', { required: true }),
      opt('force', { kind: 'flag' }),
      opt('dry-run', { kind: 'flag' }),
      opt('allow-contract', { kind: 'flag' }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'compare-baseline',
    help: '比较两个基线',
    run: _cmd_compare_baseline,
    options: [opt('old', { required: true }), opt('new', { required: true })],
  },
  {
    name: 'eval',
    help: '按质量阈值评估运行结果',
    run: _cmd_eval,
    options: [
      opt('run-dir', { required: true }),
      opt('thresholds', { required: true }),
    ],
  },
  {
    name: 'security-check',
    help: '检查路径是否在 ATD_ALLOWED_ROOTS 内',
    run: _cmd_security_check,
    options: [opt('path', { required: true })],
  },
  {
    name: 'redact',
    help: '对文本文档中的 secrets 或 PII 脱敏',
    run: _cmd_redact,
    options: [
      opt('doc', { required: true }),
      opt('out'),
      opt('mode', { choices: ['none', 'secrets', 'pii', 'all'], default: 'secrets' }),
      opt('patterns'),
      opt('block-on-redactions', { kind: 'flag' }),
    ],
  },
  {
    name: 'transition-artifact',
    help: '执行一次合法的产物生命周期迁移',
    run: _cmd_transition_artifact,
    options: [
      opt('run-dir', { required: true }),
      opt('artifact', { required: true }),
      opt('to', { required: true, choices: [...STATUSES] }),
      opt('quality-status', { choices: ['pending', 'passed', 'failed'] }),
      opt('gate', {
        choices: ['G4', 'G5', 'C-G4', 'E-G4', 'E-G5', 'E-C-G4', 'E-C-G5'],
      }),
    ],
  },
  {
    name: 'approve-automation-artifacts',
    help: '按 owning hash 口径批准自动化产物（pre-review/post-review/all）',
    run: _cmd_approve_automation_artifacts,
    options: [
      opt('run-dir', { required: true }),
      opt('phase', {
        choices: ['pre-review', 'post-review', 'all'],
        default: 'all',
      }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'verify-lifecycle',
    help: '校验哈希、状态和不可变性',
    run: _cmd_verify_lifecycle,
    options: [
      opt('run-dir', { required: true }),
      opt('baseline-dir'),
      opt('strict', { kind: 'flag' }),
    ],
  },
  {
    name: 'validate-model-output',
    help: '把一份模型/代理 JSON 响应校验为草稿产物',
    run: _cmd_validate_model_output,
    options: [opt('file', { required: true }), opt('artifact-type')],
  },
  {
    name: 'recover-lifecycle',
    help: '在运行锁下完成未决的生命周期事务',
    run: _cmd_recover_lifecycle,
    options: [opt('run-dir', { required: true })],
  },
  {
    name: 'migrate-run',
    help: '封存旧式产物哈希，并补齐缺失的生命周期台账条目',
    run: _cmd_migrate_run,
    options: [opt('run-dir', { required: true }), opt('apply', { kind: 'flag' })],
  },
  {
    name: 'derive-automation-design',
    help: '从 test-case-ir 推导 automation-design-ir 与 keyword-ir',
    run: _cmd_derive_automation_design,
    options: [
      opt('run-dir', { required: true }),
      opt('project', { required: true }),
      opt('task'),
      opt('interface'),
      opt('keyword-registry'),
      opt('dry-run', { kind: 'flag' }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'plan-automation',
    help: '生成 automation-plan-ir（代码目标、场景、环境、分片）',
    run: _cmd_plan_automation,
    options: [
      opt('run-dir', { required: true }),
      opt('project', { required: true }),
      opt('task'),
      opt('code-root'),
      opt('env-type'),
      opt('testbed'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'scaffold-automation',
    help: '在运行内 staging workspace 生成 pytest 骨架与 code-manifest',
    run: _cmd_scaffold_automation,
    options: [
      opt('run-dir', { required: true }),
      opt('project', { required: true }),
      opt('task'),
      opt('code-root'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'sync-automation-code',
    help: '重算代码哈希与状态并更新 code-manifest',
    run: _cmd_sync_automation_code,
    options: [
      opt('run-dir', { required: true }),
      opt('manifest'),
      opt('code-root'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'validate-code',
    help: '静态校验生成的测试代码并写 code-validation-report',
    run: _cmd_validate_code,
    options: [
      opt('run-dir', { required: true }),
      opt('manifest'),
      opt('code-root'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'preflight-execution',
    help: '执行环境预检并写 preflight-report-ir',
    run: _cmd_preflight_execution,
    options: [
      opt('run-dir', { required: true }),
      opt('provider', {
        choices: ['mock-pytest', 'pytest-local'],
        default: 'pytest-local',
      }),
      opt('code-root'),
      opt('env-profile'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'execute-automation',
    help: '执行计划内自动化测试并记录 execution-report-ir（默认 mock-pytest）',
    run: _cmd_execute_automation,
    options: [
      opt('run-dir', { required: true }),
      opt('provider', {
        choices: ['mock-pytest', 'pytest-local'],
        default: 'mock-pytest',
      }),
      opt('plan'),
      opt('code-root'),
      opt('env-profile'),
      opt('mock-results'),
      opt('timeout-ms', { kind: 'int' }),
      opt('append', { kind: 'flag' }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'record-execution',
    help: '把原始执行结果规范化并写 execution-report-ir',
    run: _cmd_record_execution,
    options: [
      opt('run-dir', { required: true }),
      opt('raw', { required: true }),
      opt('plan'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'check-automation-gate',
    help: '运行自动化门禁 E-G1–E-G5 或增量门禁 E-C-G1–E-C-G5',
    run: _cmd_check_automation_gate,
    options: [
      opt('gate', {
        required: true,
        choices: [
          'E-G1',
          'E-G2',
          'E-G3',
          'E-G4',
          'E-G5',
          'E-C-G1',
          'E-C-G2',
          'E-C-G3',
          'E-C-G4',
          'E-C-G5',
        ],
      }),
      opt('run-dir', { required: true }),
      opt('baseline-dir'),
      opt('change-set'),
      opt('required-case-ids'),
      opt('assurance-scope', { choices: ['contract', 'assurance'] }),
      opt('allow-mock', { kind: 'flag' }),
      opt('allow-flaky', { kind: 'flag' }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'analyze-flakes',
    help: '跨多次执行计算 flake 并写 flake-report-ir',
    run: _cmd_analyze_flakes,
    options: [
      opt('run-dir', { required: true }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'automation-review-input',
    help: '计算 E-G4 评审报告必须绑定的 input_manifest_hash',
    run: _cmd_automation_review_input,
    options: [
      opt('run-dir', { required: true }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'automation-change-set',
    help: '比较自动化基线与新运行并写 automation-change-set',
    run: _cmd_automation_change_set,
    options: [
      opt('baseline-dir', { required: true }),
      opt('run-dir', { required: true }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'build-automation-coverage',
    help: '从既有产物推导 designed/automated/verified 三层覆盖台账',
    run: _cmd_build_automation_coverage,
    options: [
      opt('run-dir', { required: true }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'plan-incremental-automation',
    help: '基于变更集计算增量自动化计划（受影响项、保留哈希、移除代码）',
    run: _cmd_plan_incremental_automation,
    options: [
      opt('run-dir', { required: true }),
      opt('baseline-dir', { required: true }),
      opt('change-set'),
      opt('code-root'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'scaffold-incremental-automation',
    help: '按增量计划只重写受影响代码、保留未变文件并删除移除用例的代码',
    run: _cmd_scaffold_incremental_automation,
    options: [
      opt('run-dir', { required: true }),
      opt('baseline-dir', { required: true }),
      opt('code-root'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'verify-automation-baseline',
    help: '校验自动化基线 manifest 的文件哈希与目标文件漂移',
    run: _cmd_verify_automation_baseline,
    options: [
      opt('baseline-dir', { required: true }),
      opt('target-root'),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'import-environment-profile',
    help: '导入并规范化环境配置为 environment-profile-ir',
    run: _cmd_import_environment_profile,
    options: [
      opt('run-dir', { required: true }),
      opt('project', { required: true }),
      opt('file', { required: true }),
      opt('task'),
      opt('dry-run', { kind: 'flag' }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'create-case-set-manifest',
    help: '扫描用例集并写出声明唯一可写来源的 case-set-manifest',
    run: _cmd_create_case_set_manifest,
    options: [
      opt('source-root', { required: true }),
      opt('format', { choices: ['yaml', 'json'] }),
      opt('dry-run', { kind: 'flag' }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'validate-case-set-manifest',
    help: '校验 case-set-manifest 与用例源是否一致',
    run: _cmd_validate_case_set_manifest,
    options: [
      opt('source-root', { required: true }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'scaffold-keyword',
    help: '按 keyword-ir 生成关键字 Python 骨架并更新实现状态',
    run: _cmd_scaffold_keyword,
    options: [
      opt('run-dir', { required: true }),
      opt('keyword-id', { required: true }),
      opt('keywords-root'),
      opt('dry-run', { kind: 'flag' }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'verify-keyword',
    help: '校验 keyword-ir 中的关键字实现并回写状态；可选按执行证据提升为 verified',
    run: _cmd_verify_keyword,
    options: [
      opt('run-dir', { required: true }),
      opt('keyword-id'),
      opt('keywords-root'),
      opt('with-execution', { kind: 'flag' }),
      opt('dry-run', { kind: 'flag' }),
      opt('json', { kind: 'flag' }),
    ],
  },
  {
    name: 'selftest',
    help: '打印工具平面状态',
    run: _cmd_selftest,
    options: [],
  },
];

const COMMAND_NAMES = COMMANDS.map((command) => command.name);

function topUsage(): string {
  return `usage: atd [-h] {${COMMAND_NAMES.join(',')}} ...`;
}

function optionUsage(option: CliOption): string {
  const flag = `--${option.name}`;
  if (option.kind === 'flag') return `[${flag}]`;
  const metavar = option.choices
    ? `{${option.choices.join(',')}}`
    : option.dest.toUpperCase();
  if (option.required) return `${flag} ${metavar}`;
  return `[${flag} ${metavar}]`;
}

function commandUsage(command: CliCommand): string {
  const parts = command.options.map(optionUsage);
  return `usage: atd ${command.name} [-h] ${parts.join(' ')}`.trimEnd();
}

function topHelp(): string {
  const lines = [
    topUsage(),
    '',
    'ATD 确定性工具平面',
    '',
    'positional arguments:',
    `  {${COMMAND_NAMES.join(',')}}`,
  ];
  for (const command of COMMANDS) {
    lines.push(`    ${command.name.padEnd(24)}${command.help}`);
  }
  lines.push(
    '',
    'options:',
    '  -h, --help              show this help message and exit',
  );
  return lines.join('\n') + '\n';
}

function commandHelp(command: CliCommand): string {
  const lines = [
    commandUsage(command),
    '',
    command.help,
    '',
    'options:',
    '  -h, --help              show this help message and exit',
  ];
  for (const option of command.options) {
    const flag = `--${option.name}`;
    const aliases = (option.aliases ?? []).map((alias) => `--${alias}`);
    const names = [flag, ...aliases].join(', ');
    lines.push(`  ${names}`);
  }
  return lines.join('\n') + '\n';
}

function cliError(message: string, command?: CliCommand): void {
  process.stderr.write(
    (command ? commandUsage(command) : topUsage()) + '\n',
  );
  process.stderr.write(
    `${command ? `atd ${command.name}` : 'atd'}: error: ${message}\n`,
  );
}

interface ParseOutcome {
  code: number;
  args: Args | null;
}

function parseCommand(
  command: CliCommand,
  rest: string[],
): ParseOutcome {
  const args: Args = { command: command.name, func: command.run };

  for (const option of command.options) {
    if ('default' in option) {
      args[option.dest] = option.default;
    }
  }

  const byName = new Map<string, CliOption>();
  for (const option of command.options) {
    byName.set(`--${option.name}`, option);
    for (const alias of option.aliases ?? []) {
      byName.set(`--${alias}`, option);
    }
  }

  const positional: string[] = [];
  let index = 0;
  while (index < rest.length) {
    const token = rest[index];
    if (token === '--') {
      positional.push(...rest.slice(index + 1));
      break;
    }
    if (!token.startsWith('-') || token === '-') {
      positional.push(token);
      index += 1;
      continue;
    }

    let nameToken = token;
    let inlineValue: string | undefined;
    const equals = token.indexOf('=');
    if (equals > 0) {
      nameToken = token.slice(0, equals);
      inlineValue = token.slice(equals + 1);
    }

    const option = byName.get(nameToken);
    if (!option) {
      cliError(
        `unrecognized arguments: ${rest.slice(index).join(' ')}`,
        command,
      );
      return { code: 2, args: null };
    }

    if (option.kind === 'flag') {
      if (inlineValue !== undefined) {
        cliError(
          `argument ${nameToken}: ignored explicit argument '${inlineValue}'`,
          command,
        );
        return { code: 2, args: null };
      }
      args[option.dest] = true;
      index += 1;
      continue;
    }

    let value: string;
    if (inlineValue !== undefined) {
      value = inlineValue;
      index += 1;
    } else {
      if (index + 1 >= rest.length) {
        cliError(`argument ${nameToken}: expected one argument`, command);
        return { code: 2, args: null };
      }
      value = rest[index + 1];
      index += 2;
    }

    if (option.kind === 'int') {
      if (!/^[+-]?\d+$/.test(value)) {
        cliError(
          `argument ${nameToken}: invalid int value: '${value}'`,
          command,
        );
        return { code: 2, args: null };
      }
      value = String(Number(value));
    }

    if (option.choices && !option.choices.includes(value)) {
      const choices = option.choices.join(', ');
      cliError(
        `argument ${nameToken}: invalid choice: '${value}' (choose from ${choices})`,
        command,
      );
      return { code: 2, args: null };
    }

    if (option.append) {
      if (!Array.isArray(args[option.dest])) args[option.dest] = [];
      (args[option.dest] as string[]).push(value);
    } else {
      args[option.dest] = value;
    }
  }

  if (positional.length > 0) {
    cliError(`unrecognized arguments: ${positional.join(' ')}`, command);
    return { code: 2, args: null };
  }

  const missing = command.options
    .filter((option) => option.required && args[option.dest] === undefined)
    .map((option) => `--${option.name}`);
  if (missing.length > 0) {
    cliError(
      `the following arguments are required: ${missing.join(', ')}`,
      command,
    );
    return { code: 2, args: null };
  }

  return { code: 0, args };
}

function helpRequested(command: CliCommand, rest: string[]): boolean {
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === '--') {
      return false;
    }
    if (token === '-h' || token === '--help') {
      return true;
    }
    if (token.startsWith('-') && token !== '-') {
      const equals = token.indexOf('=');
      const name = equals > 0 ? token.slice(0, equals) : token;
      const option = command.options.find((candidate) => {
        if (`--${candidate.name}` === name) return true;
        return (candidate.aliases ?? []).some(
          (alias) => `--${alias}` === name,
        );
      });
      if (option && option.kind !== 'flag' && equals < 0) {
        index += 1;
      }
    }
  }
  return false;
}

function parseArgv(argv: string[]): ParseOutcome {
  if (argv.length === 0) {
    cliError('the following arguments are required: command');
    return { code: 2, args: null };
  }

  const first = argv[0];
  if (first === '-h' || first === '--help') {
    process.stdout.write(topHelp());
    return { code: 0, args: null };
  }
  if (first.startsWith('-')) {
    cliError(`unrecognized arguments: ${first}`);
    return { code: 2, args: null };
  }

  const command = COMMANDS.find((item) => item.name === first);
  if (!command) {
    const choices = COMMAND_NAMES.join(', ');
    cliError(
      `argument command: invalid choice: '${first}' (choose from ${choices})`,
    );
    return { code: 2, args: null };
  }

  const rest = argv.slice(1);
  if (helpRequested(command, rest)) {
    process.stdout.write(commandHelp(command));
    return { code: 0, args: null };
  }

  return parseCommand(command, rest);
}

export async function main(argv: string[] | null = null): Promise<number> {
  const tokens = argv ?? process.argv.slice(2);
  const parsed = parseArgv(tokens);
  if (parsed.args === null) {
    return parsed.code;
  }
  const args = parsed.args;
  const errors = enforceArgs(args);
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    return 1;
  }
  return await args.func(args);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
