/** 根据需求特征做确定性测试方法选择（TypeScript 版）。 */
import { isDict, parseJson, pyJsonDumps, pyStr, sha256Text, ValueError } from './common.js';
import { readFileSync } from 'node:fs';

import { sealArtifact } from './lifecycle.js';

type JsonObject = Record<string, unknown>;

const TIME_THRESHOLD = /\d+(?:\.\d+)?\s*(?:ms|毫秒|毫秒内|秒|s|qps|tps|%)/i;
const COUNT_POLICY = /\d+\s*次/;
const NUMBERED_TARGET =
  /\d+(?:\.\d+)?\s*(?:用户|并发|qps|tps|%|毫秒|ms|秒|s)/i;

function truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (value === 0 || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value : [];
}

export function loadCatalog(path: string): JsonObject {
  const data = parseJson(readFileSync(path, 'utf8'));
  if (!isDict(data) || !Array.isArray(data['methods'])) {
    throw new ValueError(`方法目录无效：${path}`);
  }
  return data;
}

function requirementText(requirement: JsonObject): string {
  const text = (key: string): string =>
    key in requirement ? pyStr(requirement[key]) : '';
  const parts = [
    text('title'),
    text('description'),
    stringList(requirement['acceptance_criteria']).map((item) => pyStr(item)).join(' '),
    stringList(requirement['exceptions']).map((item) => pyStr(item)).join(' '),
    stringList(requirement['roles']).map((item) => pyStr(item)).join(' '),
    stringList(requirement['inputs']).map((item) => pyStr(item)).join(' '),
    stringList(requirement['outputs']).map((item) => pyStr(item)).join(' '),
    stringList(requirement['states']).map((item) => pyStr(item)).join(' '),
  ];
  return parts.join(' ');
}

function signalsFor(
  requirement: JsonObject,
  hasHistory: boolean,
): [Set<string>, Set<string>] {
  const text = requirementText(requirement);
  const lower = text.toLowerCase();
  const signals = new Set<string>();
  const provided = new Set<string>();

  if (
    truthy(requirement['boundaries']) ||
    /不得|至少|最多|不低于|不高于|不能超过|范围|最低|最高|minimum|maximum|[<>≤≥]/.test(text)
  ) {
    signals.add('boundary');
  }
  if (truthy(requirement['inputs']) || /输入|参数|字段|金额|数量/.test(text)) {
    signals.add('inputs');
  }
  if (truthy(requirement['acceptance_criteria'])) {
    signals.add('criteria');
  }
  if (
    stringList(requirement['inputs']).length >= 3 ||
    /组合|多参数|多维度/.test(text)
  ) {
    signals.add('parameters');
  }
  if (/如果|若|当|并且|或者|否则|and|or/.test(lower)) {
    signals.add('conditions');
  }
  if (
    stringList(requirement['acceptance_criteria']).length >= 2 ||
    /流程|步骤|下单|支付|取消|审批/.test(text)
  ) {
    signals.add('flow');
  }
  if (truthy(requirement['states']) || /状态|transition|取消|支付/.test(text)) {
    signals.add('states');
  }
  if (truthy(requirement['roles']) || /用户|管理员|角色|权限|VIP/.test(text)) {
    signals.add('roles');
  }
  if (/数据|字段|唯一|一致|事务|迁移|恢复|幂等/.test(text)) {
    signals.add('data');
  }
  if (
    truthy(requirement['exceptions']) ||
    /异常|失败|错误|超时|断网|重试|并发|资源|非法|空/.test(text)
  ) {
    signals.add('exceptions');
  }
  if (/超时|timeout/.test(lower)) signals.add('timeout');
  if (/断网|网络|network|离线/.test(lower)) signals.add('network');
  if (/重试|retry/.test(lower)) signals.add('retry');
  if (/并发|同时|冲突|concurrency/.test(lower)) signals.add('concurrency');
  if (/资源|配额|容量|内存|磁盘|quota/.test(lower)) signals.add('resource');
  if (/恢复|回滚|补偿|rollback|recovery/.test(lower)) signals.add('recovery');
  if (/迁移|migration|升级/.test(lower)) signals.add('migration');
  if (/性能|响应时间|吞吐|延迟|毫秒|qps|tps/.test(lower)) {
    signals.add('performance');
  }
  if (/安全|越权|注入|加密|鉴权|认证/.test(text)) signals.add('security');
  if (/可用性|可靠性|故障|宕机|sla/.test(lower)) signals.add('reliability');
  if (/兼容|浏览器|设备|版本|平台/.test(text)) signals.add('compatibility');
  if (/易用|交互|提示|体验/.test(text)) signals.add('usability');
  if (/维护|配置|运维/.test(text)) signals.add('maintainability');
  if (/扩展|扩容|规模|并发用户/.test(text)) signals.add('scalability');
  if (/日志|监控|指标|追踪|告警/.test(text)) signals.add('observability');
  if (/跨模块|接口|依赖|第三方|外部系统/.test(text)) {
    signals.add('cross_module');
  }
  if (requirement['priority'] === 'P0') signals.add('high_risk');
  if (hasHistory) signals.add('history');

  if (TIME_THRESHOLD.test(text)) {
    provided.add('performance_threshold');
    provided.add('timeout_threshold');
  }
  if (COUNT_POLICY.test(text)) provided.add('retry_policy');
  if (/上限|配额|不超过|最多/.test(text)) provided.add('resource_limit');
  if (/\d+(?:\.\d+)?%|sla/.test(lower)) provided.add('availability_target');
  if (/兼容/.test(text) && /浏览器|设备|版本|平台/.test(text)) {
    provided.add('supported_matrix');
  }
  if (NUMBERED_TARGET.test(text)) provided.add('load_target');
  if (/日志|监控|指标|追踪|告警/.test(text)) {
    provided.add('observability_signal');
  }
  if (/认证|鉴权|权限|越权/.test(text)) provided.add('security_requirement');

  return [signals, provided];
}

export function selectMethods(
  requirements: JsonObject[],
  catalog: JsonObject,
  hasHistory = false,
): JsonObject {
  const catalogMethods: unknown[] = Array.isArray(catalog['methods'])
    ? catalog['methods']
    : [];
  const methods = catalogMethods.filter(
    (method): method is JsonObject =>
      isDict(method) && method['status'] === 'active',
  );
  const requirementSignals: JsonObject = {};
  const providedByRequirement = new Map<string, Set<string>>();
  const signalRequirements = new Map<string, string[]>();

  for (const requirement of requirements) {
    if (!isDict(requirement) || !requirement['id']) continue;
    const requirementId = String(requirement['id']);
    const [signals, provided] = signalsFor(requirement, hasHistory);
    requirementSignals[requirementId] = {
      signals: [...signals].sort(),
      provided: [...provided].sort(),
    };
    providedByRequirement.set(requirementId, provided);
    for (const signal of signals) {
      const list = signalRequirements.get(signal);
      if (list) list.push(requirementId);
      else signalRequirements.set(signal, [requirementId]);
    }
  }

  let selected: JsonObject[] = [];
  for (const method of methods) {
    const matched = stringList(method['signals']).filter((signal) =>
      signalRequirements.has(String(signal)),
    );
    if (matched.length === 0) continue;
    const requirementIds: string[] = [];
    for (const signal of matched) {
      requirementIds.push(...(signalRequirements.get(String(signal)) ?? []));
    }
    const sortedRequirementIds = [...new Set(requirementIds)].sort();
    const requiresInfo: string[] = [];
    for (const info of stringList(method['requires_info'])) {
      const covered = sortedRequirementIds.some((rid) =>
        providedByRequirement.get(rid)?.has(String(info)),
      );
      if (!covered) requiresInfo.push(String(info));
    }
    selected.push({
      id: method['id'],
      name: method['name'],
      group: method['group'],
      rationale: `命中信号：${matched.join(', ')}`,
      requirement_ids: sortedRequirementIds,
      confidence: matched.length > 0 ? 0.85 : 0.6,
      requires_info: requiresInfo,
      guidance: method['guidance'] ?? '',
    });
  }

  if (selected.length === 0) {
    selected = [
      {
        id: 'equivalence-partitioning',
        name: '等价类划分（Equivalence Partitioning）',
        group: 'functional',
        rationale: '没有更强信号时采用的基线方法',
        requirement_ids: Object.keys(requirementSignals).sort(),
        confidence: 0.5,
        requires_info: [],
        guidance: '按预期行为划分输入和条件的等价类。',
      },
      {
        id: 'scenario',
        name: '场景测试（Scenario Testing）',
        group: 'functional',
        rationale: '没有更强信号时采用的基线方法',
        requirement_ids: Object.keys(requirementSignals).sort(),
        confidence: 0.5,
        requires_info: [],
        guidance: '覆盖文档中的主流程和备选流程。',
      },
    ];
  }

  return {
    methods: selected,
    requirement_signals: requirementSignals,
    registered_method_count: methods.length,
  };
}

export function buildMethodSelection(
  requirements: JsonObject[],
  catalog: JsonObject,
  hasHistory: boolean,
  projectId = 'UNKNOWN',
  taskId = 'UNKNOWN',
  createdAt = '1970-01-01T00:00:00Z',
): JsonObject {
  const result = selectMethods(requirements, catalog, hasHistory);
  return sealArtifact({
    artifact_id: 'METH-SEL-1',
    artifact_type: 'method_selection',
    schema_version: '1.0',
    project_id: projectId,
    task_id: taskId,
    source_refs: [{ document: 'method-catalog@2.0' }],
    created_by: 'atd-tool-plane',
    created_at: createdAt,
    version: 1,
    content_hash: sha256Text(pyJsonDumps(result, { sortKeys: true })),
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    methods: result['methods'],
    requirement_signals: result['requirement_signals'],
  });
}
