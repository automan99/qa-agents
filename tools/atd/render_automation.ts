/** 确定性自动化报告渲染器。 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Obj, isDict, pyOr, pyStr } from './coverage-core.js';
import { rows, escapeCell, intValue, ratioText } from './render_common.js';

export interface AutomationRenderOptions {
  baselineDir?: string | null;
}

const BASELINE_MANIFEST = 'automation-baseline-manifest.json';

const STATUS_LABELS: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  skipped: '跳过',
  error: '错误',
  blocked: '阻断',
};

/** 非通过状态中，需要进入失败/错误明细的状态。 */
const FAILURE_STATUSES = new Set(['failed', 'error']);

function _artifact(artifacts: Obj, artifactType: string): Obj | null {
  const value = artifacts[artifactType];
  return isDict(value) ? value : null;
}

/** 稳定按字符串键排序；缺键按空字符串处理。 */
function _sortBy(items: Obj[], field: string): Obj[] {
  return [...items].sort((left, right) => {
    const leftKey = pyStr(pyOr(left[field], ''));
    const rightKey = pyStr(pyOr(right[field], ''));
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
}

function _textValues(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => pyStr(item)).sort();
}

/** 返回第一个非空字符串/数字的文本表示。 */
function _firstText(...values: any[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value !== '') return value;
    if (typeof value === 'number' && !Number.isNaN(value)) return String(value);
  }
  return '';
}

/** 按状态汇总执行结果；未识别的状态保留原始键，避免丢失证据。 */
function _statusCounts(results: Obj[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const result of results) {
    const status = _firstText(result['status']) || 'unknown';
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return counts;
}

function _countLabel(counts: Map<string, number>, status: string): number {
  return counts.get(status) ?? 0;
}

function _collectResults(runs: Obj[]): Obj[] {
  const results: Obj[] = [];
  for (const run of runs) {
    const entries = Array.isArray(run['results']) ? run['results'] : [];
    for (const entry of entries) {
      if (isDict(entry)) results.push(entry);
    }
  }
  return results;
}

function _latestRun(runs: Obj[]): Obj | null {
  if (runs.length === 0) return null;
  let latest = runs[0];
  let latestKey = `${_firstText(latest['finished_at'], latest['started_at'])}\u0000${_firstText(latest['run_id'])}`;
  for (const run of runs.slice(1)) {
    const key = `${_firstText(run['finished_at'], run['started_at'])}\u0000${_firstText(run['run_id'])}`;
    if (key > latestKey) {
      latest = run;
      latestKey = key;
    }
  }
  return latest;
}

function _publishRecord(artifacts: Obj): Obj | null {
  return _artifact(artifacts, 'publish_record') ?? _artifact(artifacts, 'publish_record_ir');
}

function _published(record: Obj): boolean {
  if (record['status'] !== 'published') return false;
  // 新 publish_record 带布尔 dry_run；旧 publish_record_ir 只有 applied。
  if (typeof record['dry_run'] === 'boolean') return record['dry_run'] === false;
  return record['applied'] === true;
}

function _readBaseline(baselineDir: string | null | undefined): {
  manifest: Obj | null;
  failed: boolean;
} {
  if (!baselineDir) return { manifest: null, failed: false };
  try {
    const data = JSON.parse(readFileSync(join(baselineDir, BASELINE_MANIFEST), 'utf8'));
    if (!isDict(data)) return { manifest: null, failed: true };
    return { manifest: data, failed: false };
  } catch {
    return { manifest: null, failed: true };
  }
}

function _sourceRefLines(artifacts: Obj): string[] {
  const refs = new Set<string>();
  for (const artifactType of [
    'automation_design_ir',
    'automation_plan_ir',
    'code_manifest',
    'execution_report_ir',
  ]) {
    const artifact = _artifact(artifacts, artifactType);
    if (!artifact) continue;
    const sourceRefs = Array.isArray(artifact['source_refs']) ? artifact['source_refs'] : [];
    for (const ref of sourceRefs) {
      if (!isDict(ref)) continue;
      const type = _firstText(ref['artifact_type'], ref['source']);
      const path = _firstText(ref['path']);
      if (type || path) refs.add(`${type}${type && path ? '：' : ''}${path}`);
    }
  }
  const sorted = [...refs].sort();
  if (sorted.length === 0) return ['- 来源引用：未生成来源引用。'];
  return [`- 来源引用：${sorted.map((item) => escapeCell(item)).join('；')}`];
}

function _coverageSectionLines(artifacts: Obj): string[] {
  const coverage = _artifact(artifacts, 'automation_coverage_ir');
  if (!coverage) return ['未生成自动化覆盖报告。'];
  const summary = isDict(coverage['summary']) ? coverage['summary'] : null;
  if (!summary) return ['自动化覆盖报告缺少 summary。'];

  const total = intValue(summary['total']);
  const lines = [
    `- 总数：${total}`,
    `- 已设计：${intValue(summary['designed'])}`,
    `- 已自动化：${intValue(summary['automated'])}`,
    `- 已验证：${intValue(summary['verified'])}`,
  ];
  if (total > 0) {
    lines.push(`- 已验证比例：${ratioText(intValue(summary['verified']) / total)}`);
  }

  const byRisk = summary['by_risk'];
  if (isDict(byRisk)) {
    const levels = Object.keys(byRisk)
      .filter((level) => isDict(byRisk[level]))
      .sort();
    if (levels.length > 0) {
      lines.push('', '| 风险等级 | 总数 | 已验证 |', '|---|---|---|');
      for (const level of levels) {
        const bucket = byRisk[level] as Obj;
        lines.push(
          `| ${escapeCell(level)} | ${escapeCell(intValue(bucket['total']))} | ` +
            `${escapeCell(intValue(bucket['verified']))} |`,
        );
      }
    }
  }
  return lines;
}

function _changeSectionLines(artifacts: Obj): string[] {
  const changeSet = _artifact(artifacts, 'automation_change_set');
  if (!changeSet) return ['本次不是自动化变更运行。'];

  const lines: string[] = [];
  const summary = isDict(changeSet['summary']) ? changeSet['summary'] : null;
  const cases = isDict(changeSet['cases']) ? changeSet['cases'] : {};
  if (summary) {
    lines.push(
      `- 用例变更：新增 ${intValue(summary['added'])}，` +
        `修改 ${intValue(summary['changed'])}，` +
        `移除 ${intValue(summary['removed'])}，` +
        `未变 ${intValue(summary['unchanged'])}`,
    );
  } else {
    lines.push('- 用例变更：变更集缺少 summary。');
  }

  const code = isDict(changeSet['code']) ? changeSet['code'] : {};
  lines.push(
    `- 代码变更：受影响 ${_textValues(code['affected']).length}，` +
      `移除 ${_textValues(code['removed']).length}，` +
      `未受影响 ${_textValues(code['unaffected']).length}`,
  );

  const regression = _textValues(cases['added'])
    .concat(_textValues(cases['changed']))
    .sort();
  lines.push(
    regression.length > 0
      ? `- 回归范围：${regression.map((item) => escapeCell(item)).join('，')}`
      : '- 回归范围：无',
  );

  const incrementalPlan = _artifact(artifacts, 'automation_plan_incremental_ir');
  if (incrementalPlan) {
    const preserved = _sortBy(rows(artifacts, 'automation_plan_incremental_ir', 'preserved'), 'case_id')
      .map((item) => _firstText(item['case_id']))
      .filter((caseId) => caseId !== '');
    lines.push(
      preserved.length > 0
        ? `- 未受影响用例：${preserved.map((item) => escapeCell(item)).join('，')}`
        : '- 未受影响用例：无',
    );
  }

  const warnings = _textValues(changeSet['warnings']);
  if (warnings.length > 0) {
    lines.push(`- 警告：${warnings.map((item) => escapeCell(item)).join('；')}`);
  }
  return lines;
}

function _pendingSectionLines(artifacts: Obj): string[] {
  const pending: string[] = [];

  const design = _artifact(artifacts, 'automation_design_ir');
  if (!design) {
    pending.push('- 自动化设计：未生成。');
  } else if (Array.isArray(design['unresolved']) && design['unresolved'].length > 0) {
    const unresolved = design['unresolved']
      .map((item) =>
        isDict(item)
          ? _firstText(item['capability_id'], item['case_id'], item['id'], item['reason'])
          : pyStr(item),
      )
      .filter((item) => item !== '')
      .sort();
    if (unresolved.length > 0) {
      pending.push(`- 未解析项：${unresolved.map((item) => escapeCell(item)).join('，')}`);
    }
  }

  const planArtifact = _artifact(artifacts, 'automation_plan_ir');
  if (!planArtifact && !_artifact(artifacts, 'automation_plan_incremental_ir')) {
    pending.push('- 自动化计划：未生成。');
  }

  const manualOrPending = _sortBy(rows(artifacts, 'automation_plan_ir', 'items'), 'case_id')
    .filter((item) => {
      const disposition = _firstText(item['automation_disposition']);
      return disposition === 'manual' || disposition === 'pending';
    })
    .map((item) => `${_firstText(item['case_id'])}（${_firstText(item['automation_disposition'])}）`);
  if (manualOrPending.length > 0) {
    pending.push(`- 非自动处置：${manualOrPending.map((item) => escapeCell(item)).join('，')}`);
  }

  if (!_artifact(artifacts, 'code_manifest')) {
    pending.push('- 代码清单：未生成。');
  }
  if (!_artifact(artifacts, 'keyword_ir')) {
    pending.push('- 关键字清单：未生成。');
  }
  if (!_artifact(artifacts, 'execution_report_ir')) {
    pending.push('- 执行报告：未生成。');
  }
  if (!_artifact(artifacts, 'automation_coverage_ir')) {
    pending.push('- 自动化覆盖报告：未生成。');
  }
  if (!_artifact(artifacts, 'automation_review_report')) {
    pending.push('- 评审报告：未生成。');
  }

  const preflight = _artifact(artifacts, 'preflight_report_ir');
  if (preflight) {
    const blocking = _textValues(preflight['blocking']);
    if (blocking.length > 0) {
      pending.push(`- 预检阻塞：${blocking.map((item) => escapeCell(item)).join('；')}`);
    }
    const warnings = _textValues(preflight['warnings']);
    if (warnings.length > 0) {
      pending.push(`- 预检警告：${warnings.map((item) => escapeCell(item)).join('；')}`);
    }
  }

  const runs = rows(artifacts, 'execution_report_ir', 'runs');
  const unclassified = _collectResults(runs)
    .filter(
      (result) =>
        FAILURE_STATUSES.has(_firstText(result['status'])) &&
        _firstText(result['failure_category']) === '',
    )
    .map((result) => _firstText(result['case_id']))
    .filter((caseId) => caseId !== '')
    .sort();
  if (unclassified.length > 0) {
    pending.push(`- 未归因失败：${unclassified.map((item) => escapeCell(item)).join('，')}`);
  }

  const publish = _publishRecord(artifacts);
  if (!publish) {
    pending.push('- 发布记录：未生成。');
  } else if (!_published(publish)) {
    pending.push(`- 未发布：状态 ${escapeCell(pyOr(publish['status'], '未知'))}。`);
  }

  return pending.length > 0 ? pending : ['无待定项。'];
}

export function render_automation_document(
  artifacts: Obj,
  narrative?: Obj | null,
  options?: AutomationRenderOptions,
): string {
  const plan = _artifact(artifacts, 'automation_plan_ir');
  const design = _artifact(artifacts, 'automation_design_ir');
  const publish = _publishRecord(artifacts);
  const baseline = _readBaseline(options?.baselineDir);
  const publishBaselineId = publish ? _firstText(publish['baseline_id']) : '';
  const baselineId =
    _firstText(baseline.manifest?.['baseline_id']) || publishBaselineId;

  const lines: string[] = [
    '# 自动化测试报告',
    '',
    '> 本文档由 ATD 工具平面生成，只包含确定性章节。',
    '',
    '## 1. 概要',
    '',
  ];

  const planItems = rows(artifacts, 'automation_plan_ir', 'items');
  const dispositionCounts = new Map<string, number>();
  for (const item of planItems) {
    const disposition = _firstText(item['automation_disposition']) || 'unknown';
    dispositionCounts.set(disposition, (dispositionCounts.get(disposition) ?? 0) + 1);
  }
  lines.push(
    `- 项目：${escapeCell(_firstText(plan?.['project_id'], design?.['project_id']) || '未知')}`,
    `- 任务：${escapeCell(_firstText(plan?.['task_id'], design?.['task_id']) || '未知')}`,
    `- code root：${escapeCell(_firstText(plan?.['code_root']) || '未知')}`,
    `- target root：` +
      escapeCell(_firstText(plan?.['target_root'], publish?.['target_root']) || '未知'),
  );
  if (plan) {
    lines.push(`- 计划项：${planItems.length} 项`);
    const dispositions = [...dispositionCounts.keys()].sort();
    if (dispositions.length > 0) {
      lines.push(
        `- 自动化处置：${dispositions
          .map((key) => `${escapeCell(key)} ${dispositionCounts.get(key)}`)
          .join('，')}`,
      );
    }
  } else {
    lines.push('- 计划项：未生成自动化计划。');
  }
  const latestRun = _latestRun(rows(artifacts, 'execution_report_ir', 'runs'));
  if (latestRun) {
    lines.push(`- 最新执行 run：${escapeCell(_firstText(latestRun['run_id']) || '未知')}`);
  }

  // 2. 输入与基线
  lines.push('', '## 2. 输入与基线', '', ..._sourceRefLines(artifacts));
  const interfaces = rows(artifacts, 'interface_ir', 'interfaces');
  lines.push(
    isDict(artifacts['interface_ir'])
      ? `- 接口 IR：${interfaces.length} 个接口`
      : '- 接口 IR：未生成接口 IR。',
  );
  if (options?.baselineDir) {
    lines.push(
      baseline.failed
        ? '- 基线：基线 manifest 读取失败'
        : `- 基线：${escapeCell(baselineId || '未知')}（读取 ${BASELINE_MANIFEST}）`,
    );
  } else {
    lines.push(
      publishBaselineId
        ? `- 基线：${escapeCell(publishBaselineId)}；基线 manifest 位于外部目录，未随 run 提供`
        : '- 基线：基线 manifest 位于外部目录，未随 run 提供',
    );
  }
  const environment = _artifact(artifacts, 'environment_profile_ir');
  if (environment) {
    const envTypes = _textValues(environment['env_types']).join(', ');
    lines.push(
      `- 环境剖面：${escapeCell(_firstText(environment['env_fingerprint']) || '未知')}` +
        (envTypes ? `（env_types: ${escapeCell(envTypes)}）` : ''),
    );
  } else {
    lines.push('- 环境剖面：未生成 environment profile。');
  }

  // 3. 设计与计划
  lines.push('', '## 3. 设计与计划', '');
  if (design) {
    const bindings = Array.isArray(design['bindings']) ? design['bindings'] : [];
    const capabilities = Array.isArray(design['capabilities']) ? design['capabilities'] : [];
    const unresolved = Array.isArray(design['unresolved']) ? design['unresolved'] : [];
    lines.push(
      `- 绑定：${bindings.length} 条`,
      `- 能力：${capabilities.length} 个`,
      `- 未解析项：${unresolved.length} 个`,
    );
  } else {
    lines.push('未生成自动化设计。');
  }

  const incrementalPlan = _artifact(artifacts, 'automation_plan_incremental_ir');
  const selectedPlan = incrementalPlan ?? plan;
  if (!selectedPlan) {
    lines.push('', '未生成自动化计划。');
  } else {
    const sourceLabel = incrementalPlan ? 'automation_plan_incremental_ir' : 'automation_plan_ir';
    const selectedItems = _sortBy(
      rows(artifacts, sourceLabel, 'items'),
      'case_id',
    );
    lines.push(
      '',
      `计划来源：${sourceLabel}`,
      '',
      '| 用例 | 处置 | 代码目标 | 场景 |',
      '|---|---|---|---|',
    );
    for (const item of selectedItems) {
      const scenes = _textValues(item['scenes']).join(', ');
      lines.push(
        `| ${escapeCell(pyOr(item['case_id'], ''))} | ` +
          `${escapeCell(pyOr(item['automation_disposition'], ''))} | ` +
          `${escapeCell(pyOr(item['code_artifact'], ''))} | ${escapeCell(scenes)} |`,
      );
    }
  }

  // 4. 代码资产
  lines.push('', '## 4. 代码资产', '');
  const codeManifest = _artifact(artifacts, 'code_manifest');
  if (!codeManifest) {
    lines.push('未生成代码清单。');
  } else {
    const codeArtifacts = _sortBy(rows(artifacts, 'code_manifest', 'artifacts'), 'path');
    const statusCounts = new Map<string, number>();
    for (const entry of codeArtifacts) {
      const status = _firstText(entry['status']) || 'unknown';
      statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1);
    }
    lines.push(`- 资产：${codeArtifacts.length} 个`);
    const statuses = [...statusCounts.keys()].sort();
    if (statuses.length > 0) {
      lines.push(
        `- 状态计数：${statuses
          .map((key) => `${escapeCell(key)} ${statusCounts.get(key)}`)
          .join('，')}`,
      );
    }
    if (codeArtifacts.length > 0) {
      lines.push(
        '',
        '| 路径 | 状态 | 来源用例 | 内容哈希 |',
        '|---|---|---|---|',
      );
      for (const entry of codeArtifacts) {
        lines.push(
          `| ${escapeCell(pyOr(entry['path'], ''))} | ${escapeCell(pyOr(entry['status'], ''))} | ` +
            `${escapeCell(_textValues(entry['source_case_ids']).join(', '))} | ` +
            `${escapeCell(pyOr(entry['content_hash'], ''))} |`,
        );
      }
    }
  }

  const keywordIr = _artifact(artifacts, 'keyword_ir');
  if (!keywordIr) {
    lines.push('', '未生成关键字清单。');
  } else {
    const keywords = _sortBy(rows(artifacts, 'keyword_ir', 'keywords'), 'keyword_id');
    if (keywords.length === 0) {
      lines.push('', '无关键字。');
    } else {
      lines.push('', '| 关键字 | 命名空间/路径 | 实现状态 |', '|---|---|---|');
      for (const keyword of keywords) {
        lines.push(
          `| ${escapeCell(pyOr(keyword['keyword_id'], ''))} | ` +
            `${escapeCell(pyOr(keyword['namespace'], keyword['path']))} | ` +
            `${escapeCell(keyword['status'])} |`,
        );
      }
    }
  }

  // 5. 执行结果
  lines.push('', '## 5. 执行结果', '');
  const execution = _artifact(artifacts, 'execution_report_ir');
  const runs = _sortBy(rows(artifacts, 'execution_report_ir', 'runs'), 'run_id');
  if (!execution) {
    lines.push('未生成执行报告。');
  } else if (runs.length === 0) {
    lines.push('执行报告没有 run 记录。');
  } else {
    const allResults = _collectResults(runs);
    const totals = _statusCounts(allResults);
    lines.push(
      `- 汇总：通过 ${_countLabel(totals, 'passed')}，` +
        `失败 ${_countLabel(totals, 'failed')}，` +
        `跳过 ${_countLabel(totals, 'skipped')}，` +
        `错误 ${_countLabel(totals, 'error')}，` +
        `阻断 ${_countLabel(totals, 'blocked')}`,
      '',
      '| run_id | adapter | 开始 | 结束 | 通过 | 失败 | 跳过 | 错误 | 阻断 |',
      '|---|---|---|---|---|---|---|---|---|',
    );
    for (const run of runs) {
      const results = _collectResults([run]);
      const counts = _statusCounts(results);
      lines.push(
        `| ${escapeCell(pyOr(run['run_id'], ''))} | ${escapeCell(pyOr(run['adapter'], ''))} | ` +
          `${escapeCell(pyOr(run['started_at'], ''))} | ${escapeCell(pyOr(run['finished_at'], ''))} | ` +
          `${escapeCell(_countLabel(counts, 'passed'))} | ` +
          `${escapeCell(_countLabel(counts, 'failed'))} | ` +
          `${escapeCell(_countLabel(counts, 'skipped'))} | ` +
          `${escapeCell(_countLabel(counts, 'error'))} | ` +
          `${escapeCell(_countLabel(counts, 'blocked'))} |`,
      );
    }

    const failures: Obj[] = [];
    for (const run of runs) {
      const runId = _firstText(run['run_id']);
      const entries = _sortBy(_collectResults([run]), 'case_id');
      for (const entry of entries) {
        if (!FAILURE_STATUSES.has(_firstText(entry['status']))) continue;
        failures.push({ run_id: runId, ...entry });
      }
    }
    lines.push('', '### 失败与错误明细', '');
    if (failures.length === 0) {
      lines.push('无失败或错误结果。');
    } else {
      lines.push(
        '| run_id | 用例 | 状态 | 失败类别 | 消息 |',
        '|---|---|---|---|---|',
      );
      for (const failure of failures) {
        const status = _firstText(failure['status']);
        lines.push(
          `| ${escapeCell(pyOr(failure['run_id'], ''))} | ${escapeCell(pyOr(failure['case_id'], ''))} | ` +
            `${escapeCell(STATUS_LABELS[status] ?? status)} | ` +
            `${escapeCell(_firstText(failure['failure_category']) || '未归因')} | ` +
            `${escapeCell(pyOr(failure['message'], ''))} |`,
        );
      }
    }
  }

  // 6. 失败归因与 flake
  lines.push('', '## 6. 失败归因与 flake', '');
  const failedResults = _collectResults(runs).filter((result) =>
    FAILURE_STATUSES.has(_firstText(result['status'])),
  );
  const categoryCounts = new Map<string, number>();
  for (const result of failedResults) {
    const category = _firstText(result['failure_category']);
    if (category === '') continue;
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
  }
  if (!execution) {
    lines.push('- 失败归因：未生成执行报告。');
    lines.push('- 重试：未生成执行报告。');
  } else {
    const categories = [...categoryCounts.keys()].sort();
    lines.push(
      categories.length > 0
        ? `- 失败归因：${categories
            .map((key) => `${escapeCell(key)} ${categoryCounts.get(key)}`)
            .join('，')}`
        : '- 失败归因：无失败或错误结果。',
    );
    const retries = _collectResults(runs).filter(
      (result) => _firstText(result['retry_of']) !== '',
    ).length;
    lines.push(`- 重试：${retries} 次`);
  }

  const flake = _artifact(artifacts, 'flake_report_ir');
  if (!flake) {
    lines.push('- flake：未生成 flake 报告。');
  } else {
    const flakeSummary = isDict(flake['summary']) ? flake['summary'] : null;
    if (!flakeSummary) {
      lines.push('- flake：flake 报告缺少 summary。');
    } else {
      lines.push(
        `- flake：总数 ${intValue(flakeSummary['total'])}，` +
          `flaky ${intValue(flakeSummary['flaky'])}，` +
          `高风险 flaky ${intValue(flakeSummary['high_risk_flaky'])}，` +
          `隔离 ${intValue(flakeSummary['quarantined'])}`,
      );
    }
    const flagged = _sortBy(rows(artifacts, 'flake_report_ir', 'cases'), 'case_id').filter(
      (entry) => entry['flaky'] === true || _firstText(entry['risk']) === 'high',
    );
    if (flagged.length === 0) {
      lines.push('', '无 flaky 或高风险 flaky 用例。');
    } else {
      lines.push('', '| 用例 | flaky | 风险 | 尝试次数 |', '|---|---|---|---|');
      for (const entry of flagged) {
        lines.push(
          `| ${escapeCell(pyOr(entry['case_id'], ''))} | ` +
            `${escapeCell(entry['flaky'] === true ? '是' : '否')} | ` +
            `${escapeCell(pyOr(entry['risk'], ''))} | ${escapeCell(intValue(entry['attempts']))} |`,
        );
      }
    }
  }

  // 7. 自动化覆盖
  lines.push('', '## 7. 自动化覆盖', '', ..._coverageSectionLines(artifacts));

  // 8. 评审结论
  lines.push('', '## 8. 评审结论', '');
  const review = _artifact(artifacts, 'automation_review_report');
  if (!review) {
    lines.push('未生成评审报告。');
  } else {
    const findings = _sortBy(rows(artifacts, 'automation_review_report', 'findings'), 'case_id');
    const targets = _textValues(review['target_artifacts']);
    lines.push(
      `- 结论：${escapeCell(pyOr(review['verdict'], '未知'))}`,
      `- 评审角色：${escapeCell(pyOr(review['reviewer_role'], '未知'))}`,
      `- findings：${findings.length} 条`,
      `- 目标文件：${targets.length} 个`,
    );
    if (findings.length > 0) {
      lines.push('', '| 用例 | 严重度 | 代码 | 消息 |', '|---|---|---|---|');
      for (const finding of findings) {
        lines.push(
          `| ${escapeCell(pyOr(finding['case_id'], ''))} | ` +
            `${escapeCell(pyOr(finding['severity'], ''))} | ` +
            `${escapeCell(_firstText(finding['code'], finding['type']) || '')} | ` +
            `${escapeCell(pyOr(finding['message'], ''))} |`,
        );
      }
    }
  }

  // 9. 封存与发布
  lines.push('', '## 9. 封存与发布', '');
  if (!publish) {
    lines.push('未生成发布记录。');
  } else {
    const publishFiles = (Array.isArray(publish['files']) ? publish['files'] : []).filter(isDict);
    lines.push(
      `- 状态：${escapeCell(pyOr(publish['status'], '未知'))}`,
      `- 已发布：${_published(publish) ? '是' : '否'}`,
      `- dry-run：${publish['dry_run'] === true ? '是' : '否'}`,
      `- target root：${escapeCell(pyOr(publish['target_root'], '未知'))}`,
      `- 文件：${publishFiles.length} 个`,
      `- baseline id：${escapeCell(_firstText(publish['baseline_id']) || '未知')}`,
    );
    if (_firstText(publish['error']) !== '') {
      lines.push(`- 错误：${escapeCell(publish['error'])}`);
    }
    const fileRows = [...publishFiles].sort((left, right) => {
      const leftKey = pyStr(pyOr(left['target'], pyOr(left['source'], '')));
      const rightKey = pyStr(pyOr(right['target'], pyOr(right['source'], '')));
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
    if (fileRows.length > 0) {
      lines.push('', '| 目标 | 动作 |', '|---|---|');
      for (const file of fileRows) {
        lines.push(
          `| ${escapeCell(pyOr(file['target'], file['source']))} | ` +
            `${escapeCell(pyOr(file['action'], ''))} |`,
        );
      }
    }
  }
  if (options?.baselineDir) {
    if (baseline.failed) {
      lines.push('- 基线 manifest：基线 manifest 读取失败');
    } else if (baseline.manifest) {
      const manifest = baseline.manifest;
      const details = [
        `baseline_id ${escapeCell(_firstText(manifest['baseline_id']) || '未知')}`,
      ];
      const manifestRun = _firstText(manifest['run_id']);
      if (manifestRun) details.push(`run ${escapeCell(manifestRun)}`);
      const adapter = _firstText(manifest['adapter']);
      if (adapter) details.push(`adapter ${escapeCell(adapter)}`);
      const createdAt = _firstText(manifest['created_at']);
      if (createdAt) details.push(`created_at ${escapeCell(createdAt)}`);
      lines.push(`- 基线 manifest：${details.join('，')}`);
    }
  } else {
    lines.push('- 基线 manifest 位于外部目录，未随 run 提供。');
  }

  // 10. 变更范围（始终渲染）
  lines.push('', '## 10. 变更范围', '', ..._changeSectionLines(artifacts));

  // 11. 待定项
  lines.push('', '## 11. 待定项', '', ..._pendingSectionLines(artifacts));

  // 12. 装配说明（仅 narrative 非空）
  if (narrative !== null && narrative !== undefined) {
    lines.push('', '## 12. 装配说明', '');
    let wrote = false;
    const narrativeFields: [string, string][] = [
      ['execution_summary', '执行摘要'],
      ['coverage_summary', '覆盖摘要'],
      ['review_summary', '评审摘要'],
      ['quality_summary', '质量摘要'],
      ['strategy_rationale', '策略理由'],
    ];
    for (const [field, label] of narrativeFields) {
      const value = narrative[field];
      if (typeof value === 'string' && value.trim() !== '') {
        lines.push(`### ${label}`, '', value, '');
        wrote = true;
      }
    }
    const pendingItems = narrative['pending_items'];
    if (Array.isArray(pendingItems) && pendingItems.length > 0) {
      lines.push('### 待定项', '');
      for (const item of pendingItems) lines.push(`- ${escapeCell(item)}`);
      lines.push('');
      wrote = true;
    }
    if (!wrote) {
      const keys = Object.keys(narrative).sort();
      if (keys.length === 0) {
        lines.push('（无装配说明内容）');
      } else {
        for (const key of keys) {
          lines.push(`- ${escapeCell(key)}：${escapeCell(pyOr(narrative[key], ''))}`);
        }
      }
    }
  }

  lines.push('');
  return lines.join('\n');
}
