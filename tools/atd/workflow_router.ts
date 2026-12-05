/**
 * 统一入口的确定性 Run Router。
 *
 * 只读检测项目状态（baseline、文档哈希、进行中的 run），返回 `workflow-plan-ir`。
 * 不调用模型、不创建目录、不写文件、不写门禁；CLI 层拿到计划后再应用。
 *
 * 设计依据：`docs/superpowers/specs/2026-12-05-atd-automation-assurance-design.md`
 * §2 item 9、§5.3、§5.4、§6.0。
 *
 * 约定（与任务契约一致，coordinator 接 CLI 时需知悉）：
 * - `automation: "auto"` 在 step 选择上等同 `"off"`（只有显式 `"full"` 才追加自动化
 *   step），但仍原样保留在 `detected.automation_profile` 中。
 * - 新计划的 `steps` 只包含启用的 step（全部 `enabled: true`）；`enabled: false`
 *   只会出现在 resume 时从 `run.json.workflow_plan.steps` 原样保留的 step 上。
 * - `confirmation.required`：任何会新建或推进 run 的计划为 `true`；`resume` 和
 *   `noop` 为 `false`；检测到歧义时 `true`（resume 例外，resume 只需展示计划）。
 * - `noop` 计划没有 step，因此额外带一个可选的顶层 `reason` 说明原因。
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import {
  canonicalJson,
  isDict,
  loadJson,
  sha256File,
  sha256Text,
  utcNow,
  validateIdentifier,
  ValueError,
} from './common.js';

/* ------------------------------------------------------------------ */
/* 契约类型                                                            */
/* ------------------------------------------------------------------ */

export interface WorkflowPlanInput {
  projectId: string;
  docs: string[]; // 绝对路径；纯自动化场景可为空
  root?: string; // .atd 根目录，默认 '.atd'
  baselineDir?: string; // 显式 baseline 目录
  existingRunDir?: string; // 显式进行中的 run 目录
  automation?: 'off' | 'auto' | 'full'; // 默认 'auto'
  intent?: 'auto' | 'design' | 'change' | 'automation'; // 默认 'auto'
}

export interface WorkflowPlanStep {
  step_id: string; // S1、S2、...
  kind: 'first-design' | 'change' | 'automation' | 'automation-change';
  dag: 'first-design' | 'change' | 'automation' | 'automation-change';
  enabled: boolean;
  reason: string;
  status?: 'pending' | 'running' | 'completed' | 'failed';
}

export interface WorkflowPlan {
  artifact_id: string;
  artifact_type: 'workflow_plan_ir';
  schema_version: string;
  project_id: string;
  task_id: string;
  source_refs: Array<Record<string, unknown>>;
  created_by: string;
  created_at: string;
  version: number;
  content_hash: string;
  status: string;
  quality_status: string;
  plan_id: string;
  intent: 'first-design' | 'change' | 'automation' | 'resume' | 'noop';
  detected: {
    baseline: { id: string; path: string } | null;
    doc_changes: string[];
    automation_profile: 'off' | 'auto' | 'full';
    existing_run: string | null;
  };
  steps: WorkflowPlanStep[];
  confirmation: { required: boolean; decision_id: string | null };
  current_step?: string;
  /** noop 等没有 step 的计划用来说明原因；其它计划可省略。 */
  reason?: string;
}

/* ------------------------------------------------------------------ */
/* 内部类型与常量                                                      */
/* ------------------------------------------------------------------ */

type AutomationProfile = WorkflowPlanInput['automation'] & string;
type RequestedIntent = NonNullable<WorkflowPlanInput['intent']>;
type ResolvedIntent = WorkflowPlan['intent'];
type StepKind = WorkflowPlanStep['kind'];
type StepStatus = NonNullable<WorkflowPlanStep['status']>;

const AUTOMATION_PROFILES: readonly AutomationProfile[] = ['off', 'auto', 'full'];
const REQUESTED_INTENTS: readonly RequestedIntent[] = [
  'auto',
  'design',
  'change',
  'automation',
];
const STEP_KINDS: readonly StepKind[] = [
  'first-design',
  'change',
  'automation',
  'automation-change',
];
const STEP_STATUSES: readonly StepStatus[] = [
  'pending',
  'running',
  'completed',
  'failed',
];
const FINISHED_STATES = new Set(['completed', 'complete', 'sealed', 'done', 'finished']);
const STEP_ID_RE = /^S[0-9]+$/;

interface DetectedBaseline {
  id: string;
  path: string;
}

interface DetectedRun {
  dir: string;
  data: Record<string, unknown>;
  id: string;
}

interface DocInfo {
  path: string;
  name: string;
  sha256: string | null;
}

interface DocFacts {
  docs: DocInfo[];
  changes: string[];
  ambiguity: string | null;
}

interface PlanAssembly {
  projectId: string;
  automation: AutomationProfile;
  intent: ResolvedIntent;
  steps: WorkflowPlanStep[];
  detected: WorkflowPlan['detected'];
  docs: DocInfo[];
  baseline: DetectedBaseline | null;
  ambiguity: string | null;
  currentStep?: string;
  reason?: string;
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function safeReaddir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

function asStepKind(value: unknown): StepKind | null {
  return typeof value === 'string' && (STEP_KINDS as readonly string[]).includes(value)
    ? (value as StepKind)
    : null;
}

function asStepStatus(value: unknown): StepStatus | null {
  return typeof value === 'string' && (STEP_STATUSES as readonly string[]).includes(value)
    ? (value as StepStatus)
    : null;
}

function normalizeAutomation(value: unknown): AutomationProfile {
  const profile = value ?? 'auto';
  if (typeof profile !== 'string' || !(AUTOMATION_PROFILES as readonly string[]).includes(profile)) {
    throw new ValueError(`无效的 automation profile：${String(profile)}`);
  }
  return profile as AutomationProfile;
}

function normalizeIntent(value: unknown): RequestedIntent {
  const intent = value ?? 'auto';
  if (typeof intent !== 'string' || !(REQUESTED_INTENTS as readonly string[]).includes(intent)) {
    throw new ValueError(`无效的 intent：${String(intent)}`);
  }
  return intent as RequestedIntent;
}

function normalizeDocs(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new ValueError('docs 必须是字符串数组');
  }
  return [...new Set((value as string[]).map((doc) => resolve(doc)))].sort();
}

/* ------------------------------------------------------------------ */
/* 检测：baseline                                                      */
/* ------------------------------------------------------------------ */

function readBaseline(baselinePath: string): DetectedBaseline {
  let id = basename(baselinePath);
  const manifestPath = join(baselinePath, 'manifest.json');
  if (existsSync(manifestPath)) {
    try {
      const manifest = loadJson(manifestPath);
      if (typeof manifest['baseline_id'] === 'string' && manifest['baseline_id']) {
        id = manifest['baseline_id'];
      }
    } catch {
      /* manifest 不可读时用目录名作为 id；文档清单缺失会触发歧义确认。 */
    }
  }
  return { id, path: baselinePath };
}

function detectBaseline(
  root: string,
  projectId: string,
  baselineDir: string | undefined,
): { baseline: DetectedBaseline | null; ambiguity: string | null } {
  if (baselineDir !== undefined) {
    const dir = resolve(baselineDir);
    if (!existsSync(dir) || !isDir(dir)) {
      return { baseline: null, ambiguity: `baseline directory not found: ${dir}` };
    }
    return { baseline: readBaseline(dir), ambiguity: null };
  }

  const base = join(root, 'projects', projectId, 'baselines');
  const candidates = safeReaddir(base)
    .filter((name) => {
      const dir = join(base, name);
      if (!isDir(dir)) return false;
      return existsSync(join(dir, 'manifest.json')) || isDir(join(dir, 'artifacts'));
    })
    .sort();
  if (candidates.length === 0) return { baseline: null, ambiguity: null };

  // 词法序最大者 = 最新 baseline，保证确定性。
  const latest = join(base, candidates[candidates.length - 1] as string);
  return { baseline: readBaseline(latest), ambiguity: null };
}

/* ------------------------------------------------------------------ */
/* 检测：进行中的 run                                                   */
/* ------------------------------------------------------------------ */

function readRun(runDir: string): DetectedRun {
  const data = loadJson(join(runDir, 'run.json'));
  const id =
    typeof data['run_id'] === 'string' && data['run_id'] ? data['run_id'] : basename(runDir);
  return { dir: runDir, data, id };
}

function currentStepUnfinished(run: Record<string, unknown>): boolean {
  const workflowPlan = run['workflow_plan'];
  if (!isDict(workflowPlan)) return false;
  const current = workflowPlan['current_step'];
  if (typeof current !== 'string' || current.length === 0) return false;
  const steps = workflowPlan['steps'];
  if (!Array.isArray(steps)) return true;
  const match = steps.find(
    (step) => isDict(step) && (step['step_id'] === current || step['kind'] === current),
  );
  if (!isDict(match)) return true;
  return asStepStatus(match['status']) !== 'completed';
}

function detectRun(
  root: string,
  projectId: string,
  existingRunDir: string | undefined,
): { run: DetectedRun | null; ambiguity: string | null } {
  if (existingRunDir !== undefined) {
    const dir = resolve(existingRunDir);
    const runJson = join(dir, 'run.json');
    if (!existsSync(runJson)) {
      return { run: null, ambiguity: `run.json not found in existingRunDir: ${dir}` };
    }
    try {
      // 显式指定的 run 即使 state 不是 running 也按进行中计划处理（resume）。
      return { run: readRun(dir), ambiguity: null };
    } catch {
      return { run: null, ambiguity: `cannot read run.json: ${runJson}` };
    }
  }

  const base = join(root, 'projects', projectId, 'runs');
  const candidates = safeReaddir(base)
    .filter((name) => existsSync(join(base, name, 'run.json')))
    .sort();
  if (candidates.length === 0) return { run: null, ambiguity: null };

  const latest = join(base, candidates[candidates.length - 1] as string);
  let run: DetectedRun;
  try {
    run = readRun(latest);
  } catch {
    return { run: null, ambiguity: `cannot read run.json: ${join(latest, 'run.json')}` };
  }
  const state = run.data['state'];
  if (state === 'running' || currentStepUnfinished(run.data)) {
    return { run, ambiguity: null };
  }
  return { run: null, ambiguity: null };
}

/* ------------------------------------------------------------------ */
/* 检测：文档与变化                                                    */
/* ------------------------------------------------------------------ */

function documentsFromManifest(
  manifestPath: string,
): Array<Record<string, unknown>> | null {
  if (!existsSync(manifestPath)) return null;
  let data: Record<string, unknown>;
  try {
    data = loadJson(manifestPath);
  } catch {
    return null;
  }
  const documents = data['documents'];
  return Array.isArray(documents) ? documents.filter(isDict) : null;
}

function sourceRunDirs(baselinePath: string, sourceRun: string): string[] {
  // publish_baseline 原样保存传入的 runDir：先按进程 cwd 解析（正常调用方式），
  // 再按 baseline 目录解析作为兜底，去重后保持顺序。
  return [...new Set([resolve(sourceRun), resolve(baselinePath, sourceRun)])];
}

function baselineDocuments(baseline: DetectedBaseline): Array<Record<string, unknown>> | null {
  const manifestPath = join(baseline.path, 'manifest.json');
  if (existsSync(manifestPath)) {
    let manifest: Record<string, unknown> | null = null;
    try {
      manifest = loadJson(manifestPath);
    } catch {
      manifest = null;
    }
    if (manifest !== null) {
      const documents = manifest['documents'];
      if (Array.isArray(documents)) return documents.filter(isDict);

      // publish_baseline 的真实输出没有 documents[]，只有 source_run；此时从
      // 源 run 的 inputs/manifest.json 读取文档清单（publish_baseline 不复制 inputs/）。
      const sourceRun = manifest['source_run'];
      if (typeof sourceRun === 'string' && sourceRun) {
        for (const runDir of sourceRunDirs(baseline.path, sourceRun)) {
          const documentsFromRun = documentsFromManifest(
            join(runDir, 'inputs', 'manifest.json'),
          );
          if (documentsFromRun !== null) return documentsFromRun;
        }
      }
    }
  }

  // source_run 缺失/不可读时的兜底：baseline 自身拷贝的 inputs/（若有）。
  return documentsFromManifest(join(baseline.path, 'inputs', 'manifest.json'));
}

function baselineEntryName(entry: Record<string, unknown>): string | null {
  if (typeof entry['name'] === 'string' && entry['name']) return entry['name'];
  if (typeof entry['path'] === 'string' && entry['path']) return basename(entry['path']);
  return null;
}

function inspectDocs(docsInput: string[], baseline: DetectedBaseline | null): DocFacts {
  let ambiguity: string | null = null;
  const docs: DocInfo[] = docsInput.map((path) => {
    let sha256: string | null = null;
    try {
      sha256 = sha256File(path);
    } catch {
      ambiguity = ambiguity ?? `cannot read document: ${path}`;
    }
    return { path, name: basename(path), sha256 };
  });

  if (baseline === null) {
    // 没有 baseline 时所有文档都是未纳入基线的“新文档”。
    return { docs, changes: docs.map((doc) => doc.path).sort(), ambiguity };
  }

  const entries = baselineDocuments(baseline);
  if (entries === null) {
    if (docs.length === 0) return { docs, changes: [], ambiguity };
    return {
      docs,
      changes: [...new Set(['baseline_has_no_doc_manifest', ...docs.map((doc) => doc.path)])].sort(),
      ambiguity: ambiguity ?? 'baseline has no document manifest',
    };
  }

  // 按 name（回退 path 的 basename）建立索引；同名时按 name+path 排序后取最后一条，
  // 保证确定性。比较先按 name，再按 path。
  const ordered = [...entries].sort((a, b) => {
    const nameA = baselineEntryName(a) ?? '';
    const nameB = baselineEntryName(b) ?? '';
    if (nameA !== nameB) return nameA < nameB ? -1 : 1;
    const pathA = typeof a['path'] === 'string' ? a['path'] : '';
    const pathB = typeof b['path'] === 'string' ? b['path'] : '';
    return pathA < pathB ? -1 : pathA > pathB ? 1 : 0;
  });

  const byName = new Map<string, { sha256: string | null; path: string }>();
  for (const entry of ordered) {
    const name = baselineEntryName(entry);
    if (name === null) continue;
    const sha256 = typeof entry['sha256'] === 'string' ? entry['sha256'] : null;
    if (sha256 === null) ambiguity = ambiguity ?? `baseline document entry missing sha256: ${name}`;
    const path = typeof entry['path'] === 'string' && entry['path'] ? entry['path'] : name;
    byName.set(name, { sha256, path });
  }

  const changes = new Set<string>();
  const currentNames = new Set(docs.map((doc) => doc.name));
  for (const doc of docs) {
    const entry = byName.get(doc.name);
    if (!entry || entry.sha256 === null || entry.sha256 !== doc.sha256) {
      changes.add(doc.path);
    }
  }
  for (const [name, entry] of byName) {
    if (!currentNames.has(name)) changes.add(entry.path);
  }

  return { docs, changes: [...changes].sort(), ambiguity };
}

/* ------------------------------------------------------------------ */
/* 计划装配                                                            */
/* ------------------------------------------------------------------ */

function makeStep(index: number, kind: StepKind, reason: string): WorkflowPlanStep {
  return { step_id: `S${index}`, kind, dag: kind, enabled: true, reason };
}

function appendAmbiguity(steps: WorkflowPlanStep[], ambiguity: string | null): WorkflowPlanStep[] {
  if (ambiguity === null || steps.length === 0) return steps;
  const [first, ...rest] = steps;
  return [{ ...(first as WorkflowPlanStep), reason: `${(first as WorkflowPlanStep).reason}; ambiguous: ${ambiguity}` }, ...rest];
}

function buildSourceRefs(
  projectId: string,
  docs: DocInfo[],
  baseline: DetectedBaseline | null,
): Array<Record<string, unknown>> {
  if (docs.length === 0) {
    return [{ source: 'workflow-router', project: projectId }];
  }
  const refs: Array<Record<string, unknown>> = docs.map((doc) => ({
    source: 'document',
    name: doc.name,
    path: doc.path,
    sha256: doc.sha256,
  }));
  if (baseline !== null) {
    refs.push({ source: 'baseline', id: baseline.id, path: baseline.path });
  }
  return refs;
}

function assemblePlan(assembly: PlanAssembly): WorkflowPlan {
  const steps = appendAmbiguity(assembly.steps, assembly.ambiguity);
  const required =
    assembly.intent === 'resume'
      ? false
      : assembly.ambiguity !== null || steps.length > 0;

  const docHashes = assembly.docs
    .map((doc) => ({ name: doc.name, path: doc.path, sha256: doc.sha256 }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  // plan_id 只取决于规范化输入，不含 created_at。
  const planIdDigest = sha256Text(
    canonicalJson({
      projectId: assembly.projectId,
      baselineId: assembly.baseline?.id ?? null,
      docHashes,
      automation: assembly.automation,
      intent: assembly.intent,
    }),
  );
  const planId = `PLAN-${planIdDigest.slice('sha256:'.length, 'sha256:'.length + 12)}`;

  const fields: Omit<WorkflowPlan, 'content_hash'> = {
    artifact_id: planId,
    artifact_type: 'workflow_plan_ir',
    schema_version: '1.0',
    project_id: assembly.projectId,
    task_id: assembly.projectId,
    source_refs: buildSourceRefs(assembly.projectId, assembly.docs, assembly.baseline),
    created_by: 'workflow-router',
    created_at: utcNow(),
    version: 1,
    status: 'draft',
    quality_status: 'pending',
    plan_id: planId,
    intent: assembly.intent,
    detected: assembly.detected,
    steps,
    confirmation: { required, decision_id: null },
  };
  if (assembly.currentStep !== undefined) fields.current_step = assembly.currentStep;
  if (assembly.reason !== undefined) fields.reason = assembly.reason;

  return { ...fields, content_hash: sha256Text(canonicalJson(fields)) };
}

function detectedFacts(
  docs: DocFacts,
  baseline: DetectedBaseline | null,
  automation: AutomationProfile,
  run: DetectedRun | null,
): WorkflowPlan['detected'] {
  return {
    baseline: baseline === null ? null : { id: baseline.id, path: baseline.path },
    doc_changes: docs.changes,
    automation_profile: automation,
    existing_run: run === null ? null : run.id,
  };
}

/* ------------------------------------------------------------------ */
/* resume                                                              */
/* ------------------------------------------------------------------ */

function inferCurrentStep(run: Record<string, unknown>, dag: StepKind): string | null {
  // 只有 state=running 才有明确的“当前 step”。旧 run 没有 workflow_plan 时，
  // 用 run.json.dag 作为当前 step 名称。
  const state = typeof run['state'] === 'string' ? run['state'].toLowerCase() : '';
  return state === 'running' ? dag : null;
}

function buildResumePlan(
  projectId: string,
  automation: AutomationProfile,
  run: DetectedRun,
  docs: DocFacts,
  baseline: DetectedBaseline | null,
): WorkflowPlan {
  const workflowPlan = isDict(run.data['workflow_plan']) ? run.data['workflow_plan'] : {};
  const state = typeof run.data['state'] === 'string' ? run.data['state'].toLowerCase() : '';
  const finished = FINISHED_STATES.has(state);
  const dag = asStepKind(run.data['dag']) ?? 'first-design';

  const storedCurrent =
    typeof workflowPlan['current_step'] === 'string' && workflowPlan['current_step']
      ? workflowPlan['current_step']
      : null;
  const currentStep = storedCurrent ?? inferCurrentStep(run.data, dag);

  const storedSteps = Array.isArray(workflowPlan['steps'])
    ? workflowPlan['steps'].filter(isDict)
    : [];

  let steps: WorkflowPlanStep[];
  if (storedSteps.length > 0) {
    const currentIndex =
      currentStep === null
        ? -1
        : storedSteps.findIndex(
            (step) => step['step_id'] === currentStep || step['kind'] === currentStep,
          );
    steps = storedSteps.map((step, index) => {
      const kind = asStepKind(step['kind']) ?? asStepKind(step['dag']) ?? 'first-design';
      const dagValue = asStepKind(step['dag']) ?? kind;
      let status: StepStatus;
      const storedStatus = asStepStatus(step['status']);
      if (storedStatus !== null) status = storedStatus;
      else if (finished) status = 'completed';
      else if (currentIndex >= 0 && index < currentIndex) status = 'completed';
      else if (index === currentIndex) status = 'running';
      else status = 'pending';

      const rawStepId = typeof step['step_id'] === 'string' ? step['step_id'] : '';
      const stepId = STEP_ID_RE.test(rawStepId) ? rawStepId : `S${index + 1}`;
      return {
        step_id: stepId,
        kind,
        dag: dagValue,
        enabled: typeof step['enabled'] === 'boolean' ? step['enabled'] : true,
        reason:
          typeof step['reason'] === 'string' && step['reason']
            ? step['reason']
            : 'resumed from run.json.workflow_plan',
        status,
      };
    });
  } else {
    steps = [
      {
        step_id: 'S1',
        kind: dag,
        dag,
        enabled: true,
        reason:
          currentStep === null
            ? 'legacy run without workflow_plan'
            : 'inferred from run.json.dag',
        status: finished ? 'completed' : currentStep === null ? 'pending' : 'running',
      },
    ];
  }

  return assemblePlan({
    projectId,
    automation,
    intent: 'resume',
    steps,
    detected: detectedFacts(docs, baseline, automation, run),
    docs: docs.docs,
    baseline,
    ambiguity: null,
    ...(currentStep === null ? {} : { currentStep }),
  });
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

export function planWorkflow(input: WorkflowPlanInput): WorkflowPlan {
  if (!isDict(input)) {
    throw new ValueError('planWorkflow 需要输入对象');
  }
  const projectId = validateIdentifier(input.projectId, 'project_id');
  const docsInput = normalizeDocs(input.docs);
  const automation = normalizeAutomation(input.automation);
  const requestedIntent = normalizeIntent(input.intent);
  const root = resolve(input.root ?? '.atd');

  const baselineProbe = detectBaseline(root, projectId, input.baselineDir);
  const runProbe = detectRun(root, projectId, input.existingRunDir);
  const baseline = baselineProbe.baseline;
  const docs = inspectDocs(docsInput, baseline);

  const ambiguity =
    baselineProbe.ambiguity ?? runProbe.ambiguity ?? docs.ambiguity;
  const detected = detectedFacts(docs, baseline, automation, runProbe.run);

  // 1. 进行中的 run：继续，不新建。
  if (runProbe.run !== null) {
    return buildResumePlan(projectId, automation, runProbe.run, docs, baseline);
  }

  // 2. 没有 baseline。
  if (baseline === null) {
    if (requestedIntent === 'change') throw new ValueError('no baseline for change');
    if (requestedIntent === 'automation') throw new ValueError('no baseline for automation');

    const steps = [
      makeStep(
        1,
        'first-design',
        requestedIntent === 'design' ? 'no baseline; explicit intent=design' : 'no baseline',
      ),
    ];
    if (automation === 'full') steps.push(makeStep(steps.length + 1, 'automation', 'automation=full'));
    return assemblePlan({
      projectId,
      automation,
      intent: 'first-design',
      steps,
      detected,
      docs: docs.docs,
      baseline,
      ambiguity,
    });
  }

  // 5. 显式 design/change 但没有提供文档：歧义，给出最佳努力计划并强制确认。
  if (docsInput.length === 0 && (requestedIntent === 'design' || requestedIntent === 'change')) {
    const kind: StepKind = requestedIntent === 'design' ? 'first-design' : 'change';
    const steps = [
      makeStep(1, kind, `explicit intent=${requestedIntent} but no documents provided`),
    ];
    if (kind === 'first-design' && automation === 'full') {
      steps.push(makeStep(2, 'automation', 'automation=full'));
    }
    return assemblePlan({
      projectId,
      automation,
      intent: kind,
      steps,
      detected,
      docs: docs.docs,
      baseline,
      ambiguity: ambiguity ?? `no documents provided for intent=${requestedIntent}`,
    });
  }

  // 3. baseline 存在且文档有变化。
  if (docs.changes.length > 0) {
    if (requestedIntent === 'design') {
      const steps = [
        makeStep(1, 'first-design', 'explicit intent=design overrides detected document changes'),
      ];
      if (automation === 'full') steps.push(makeStep(2, 'automation', 'automation=full'));
      return assemblePlan({
        projectId,
        automation,
        intent: 'first-design',
        steps,
        detected,
        docs: docs.docs,
        baseline,
        ambiguity,
      });
    }
    if (requestedIntent === 'automation') {
      return assemblePlan({
        projectId,
        automation,
        intent: 'automation',
        steps: [makeStep(1, 'automation-change', 'documents changed; explicit intent=automation')],
        detected,
        docs: docs.docs,
        baseline,
        ambiguity,
      });
    }

    const steps = [
      makeStep(
        1,
        'change',
        requestedIntent === 'change'
          ? 'explicit intent=change with document changes'
          : 'baseline exists and documents changed',
      ),
    ];
    if (automation === 'full') {
      steps.push(makeStep(2, 'automation-change', 'documents changed; automation=full'));
    }
    return assemblePlan({
      projectId,
      automation,
      intent: 'change',
      steps,
      detected,
      docs: docs.docs,
      baseline,
      ambiguity,
    });
  }

  // 4. baseline 存在且文档未变化。
  if (requestedIntent === 'automation') {
    return assemblePlan({
      projectId,
      automation,
      intent: 'automation',
      steps: [makeStep(1, 'automation', 'explicit intent=automation')],
      detected,
      docs: docs.docs,
      baseline,
      ambiguity,
    });
  }
  if (requestedIntent === 'design' || requestedIntent === 'change') {
    return assemblePlan({
      projectId,
      automation,
      intent: 'noop',
      steps: [],
      detected,
      docs: docs.docs,
      baseline,
      ambiguity,
      reason: `no document changes for intent=${requestedIntent}`,
    });
  }
  if (automation === 'full') {
    return assemblePlan({
      projectId,
      automation,
      intent: 'automation',
      steps: [makeStep(1, 'automation', 'no document changes and automation=full')],
      detected,
      docs: docs.docs,
      baseline,
      ambiguity,
    });
  }

  return assemblePlan({
    projectId,
    automation,
    intent: 'noop',
    steps: [],
    detected,
    docs: docs.docs,
    baseline,
    ambiguity,
    reason: 'no changes and automation not requested',
  });
}
