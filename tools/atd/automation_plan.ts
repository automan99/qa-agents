/** 把用例映射为确定性的自动化代码目标、场景、环境与分片。
 *
 * 本模块只读取 `automation-design-ir` 与 `test-case-ir`，产出
 * `automation-plan-ir`；不执行测试，也不调用 Python。
 */
import { basename, join, relative, resolve, sep } from 'node:path';

import {
  ValueError,
  loadJson,
  pyJsonDumps,
  sha256Text,
  utcNow,
  writeJsonAtomic,
} from './common.js';
import { isWithin } from './security.js';

export interface PlanAutomationOptions {
  runDir: string;
  projectId: string;
  taskId?: string;
  /** 默认 `<runDir>/workspace/code`，必须位于 runDir 内。 */
  codeRoot?: string;
  /** 默认 `"default"`。 */
  envType?: string;
  /** 默认 `null`。 */
  testbed?: string | null;
}

export interface PlanAutomationResult {
  planPath: string;
  plan: Record<string, unknown>;
}

type Dict = Record<string, unknown>;

function asDict(value: unknown): Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Dict)
    : {};
}

function asDictArray(value: unknown): Dict[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is Dict =>
      typeof item === 'object' && item !== null && !Array.isArray(item),
  );
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function str(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return String(value);
}

/** 用例/模块 slug：小写、非字母数字变 `_`、折叠重复并去掉首尾 `_`。 */
export function toAutomationSlug(value: unknown): string {
  const source = str(value).toLowerCase();
  return source
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+$/, '');
}

function relativePosix(root: string, target: string): string {
  const rel = relative(resolve(root), resolve(target));
  if (rel === '') return '.';
  return rel.split(sep).join('/');
}

const SCENE_ORDER = ['browser', 'common', 'mcp', 'desktop'] as const;

function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function caseSceneText(testCase: Dict): string {
  const parts: string[] = [textOf(testCase['title'])];
  for (const field of ['preconditions', 'steps', 'expected_results']) {
    const values = testCase[field];
    if (Array.isArray(values)) {
      for (const value of values) parts.push(textOf(value));
    }
  }
  return parts.join('\n');
}

/** 从用例文本推断场景，按 browser/common/mcp/desktop 固定顺序返回。 */
export function inferScenes(testCase: Dict): string[] {
  const text = caseSceneText(testCase);
  const found = new Set<string>();
  if (/浏览器|网页|页面|点击|\bbrowser\b|\bui\b/i.test(text)) {
    found.add('browser');
  }
  if (/桌面|窗口|\bdesktop\b/i.test(text)) {
    found.add('desktop');
  }
  if (/工具调用|\bmcp\b/i.test(text)) {
    found.add('mcp');
  }
  if (/数据库|\bsql\b|\bssh\b|接口|\bapi\b|\bhttp\b|\bdb\b/i.test(text)) {
    found.add('common');
  }
  if (found.size === 0) found.add('common');
  return SCENE_ORDER.filter((scene) => found.has(scene));
}

/** 汇总某用例在设计中关联到的能力关键字（去重并排序）。 */
function keywordIdsForCase(design: Dict, caseId: string): string[] {
  const capabilities = asDictArray(design['capabilities']);
  const byId = new Map<string, Dict>();
  for (const capability of capabilities) {
    const capabilityId = str(capability['capability_id']);
    if (capabilityId) byId.set(capabilityId, capability);
  }

  const capabilityIds = new Set<string>();
  for (const capability of capabilities) {
    if (
      asStringArray(capability['case_ids']).includes(caseId) &&
      str(capability['capability_id'])
    ) {
      capabilityIds.add(str(capability['capability_id']));
    }
  }
  for (const binding of asDictArray(design['bindings'])) {
    if (str(binding['case_id']) !== caseId) continue;
    for (const capabilityId of asStringArray(binding['capability_ids'])) {
      capabilityIds.add(capabilityId);
    }
  }

  const keywords = new Set<string>();
  for (const capabilityId of capabilityIds) {
    const capability = byId.get(capabilityId);
    if (!capability) continue;
    const keyword = str(capability['keyword_ref']);
    if (keyword) keywords.add(keyword);
  }
  return [...keywords].sort();
}

/** 读取设计里的自动化处置；支持映射和数组两种写法，默认 `auto`。 */
function dispositionForCase(design: Dict, caseId: string): string {
  const raw = design['case_dispositions'];
  const pick = (value: unknown): string | null => {
    if (typeof value === 'string' && value) return value;
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const record = value as Dict;
      for (const key of ['automation_disposition', 'disposition']) {
        const candidate = record[key];
        if (typeof candidate === 'string' && candidate) return candidate;
      }
    }
    return null;
  };

  if (Array.isArray(raw)) {
    for (const entry of asDictArray(raw)) {
      if (str(entry['case_id']) !== caseId) continue;
      const value = pick(entry);
      if (value) return value;
    }
    return 'auto';
  }
  if (typeof raw === 'object' && raw !== null) {
    const value = pick((raw as Dict)[caseId]);
    if (value) return value;
  }
  return 'auto';
}

function defaultTaskId(runDir: string): string {
  return basename(runDir) || 'automation';
}

export function planAutomation(
  options: PlanAutomationOptions,
): PlanAutomationResult {
  const runDir = resolve(options.runDir);
  const codeRoot = resolve(
    options.codeRoot ?? join(runDir, 'workspace', 'code'),
  );
  if (!isWithin(runDir, codeRoot)) {
    throw new ValueError(`codeRoot 必须位于 runDir 内：${codeRoot}`);
  }

  const design = loadJson(
    join(runDir, 'artifacts', 'automation-design-ir.json'),
  );
  const caseIr = loadJson(join(runDir, 'artifacts', 'test-case-ir.json'));
  const testCases = asDictArray(caseIr['test_cases']);

  const envType = options.envType ?? 'default';
  const testbed = options.testbed ?? null;

  const prepared = testCases.map((testCase) => {
    const caseId = str(testCase['case_id']);
    const moduleSlug =
      toAutomationSlug(testCase['module']) || 'unclassified';
    const caseSlug = toAutomationSlug(caseId) || 'case';
    const codeArtifact = `tests/${moduleSlug}/test_${caseSlug}.py`;
    const item: Dict = {
      case_id: caseId,
      code_artifact: codeArtifact,
      target_path: codeArtifact,
      language: 'python',
      framework: 'pytest',
      env_type: envType,
      testbed,
      scenes: inferScenes(testCase),
      keyword_ids: keywordIdsForCase(design, caseId),
      shard_id: '',
      automation_disposition: dispositionForCase(design, caseId),
      depends_on: [],
    };
    return { item, moduleSlug };
  });

  const moduleSlugs = [...new Set(prepared.map((entry) => entry.moduleSlug))].sort();
  const shardByModule = new Map<string, string>();
  moduleSlugs.forEach((moduleSlug, index) => {
    shardByModule.set(moduleSlug, `shard-${String(index + 1).padStart(3, '0')}`);
  });

  const shards = moduleSlugs.map((moduleSlug) => ({
    shard_id: shardByModule.get(moduleSlug) ?? 'shard-001',
    module: moduleSlug,
    env_type: envType,
    case_ids: prepared
      .filter((entry) => entry.moduleSlug === moduleSlug)
      .map((entry) => str(entry.item['case_id'])),
  }));

  const items = prepared.map((entry) => ({
    ...entry.item,
    shard_id: shardByModule.get(entry.moduleSlug) ?? 'shard-001',
  }));

  const codeRootRelative = relativePosix(runDir, codeRoot);
  const core: Dict = {
    code_root: codeRootRelative,
    target_root: null,
    items,
    shards,
  };
  const contentHash = sha256Text(pyJsonDumps(core, { sortKeys: true }));
  const artifactId = `APIR-${contentHash.slice('sha256:'.length, 'sha256:'.length + 12)}`;

  const plan: Dict = {
    artifact_id: artifactId,
    artifact_type: 'automation_plan_ir',
    schema_version: '1.0',
    project_id: options.projectId,
    task_id:
      options.taskId !== undefined && options.taskId !== ''
        ? options.taskId
        : defaultTaskId(runDir),
    source_refs: [
      {
        artifact_type: 'automation_design_ir',
        path: 'artifacts/automation-design-ir.json',
      },
      { artifact_type: 'test_case_ir', path: 'artifacts/test-case-ir.json' },
    ],
    created_by: 'automation-plan',
    created_at: utcNow(),
    version: 1,
    content_hash: contentHash,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    ...core,
  };

  const planPath = join(runDir, 'artifacts', 'automation-plan-ir.json');
  writeJsonAtomic(planPath, plan);

  return { planPath, plan };
}

export const plan_automation = planAutomation;
