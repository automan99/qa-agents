/** 确定性测试设计报告渲染器。 */
import { coverage_metrics } from './coverage.js';
import { Obj, isDict, pyOr, pyStr, pyTruthy } from './coverage-core.js';
import { rows, escapeCell, intValue, ratioText } from './render_common.js';
import { build_traceability } from './traceability.js';

function _coverage_rows(
  breakdown: any,
  options: { sortAlphabetically?: boolean } = {},
): [string, Obj][] {
  const sortAlphabetically = options.sortAlphabetically ?? true;
  if (!isDict(breakdown)) return [];
  const rows: [string, Obj][] = Object.entries(breakdown)
    .filter(([, value]) => isDict(value))
    .map(([key, value]) => [pyStr(key), value as Obj]);
  if (sortAlphabetically) rows.sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  return rows;
}

function _coverage_section_lines(artifacts: Obj, traceability: Obj): string[] {
  const ledger = artifacts['coverage_obligation_ir'];
  if (!isDict(ledger)) return ['未生成覆盖义务台账。'];
  const summary = isDict(ledger['summary']) ? ledger['summary'] : {};
  const metrics = coverage_metrics(ledger);
  const requirements = traceability['coverage']['requirements'];
  const total = intValue(summary['total']);
  const lines: string[] = [
    `- L1 需求覆盖：${requirements['covered']}/${requirements['total']}`,
    '- L2 覆盖项（点级）：' + `${ratioText(metrics['point_obligation_coverage'])}`,
    '- L2 覆盖项（用例证据）：' + `${ratioText(metrics['obligation_evidence_coverage'])}`,
    '- L2 处置完整度：' + `${ratioText(metrics['obligation_disposition_completeness'])}`,
    '- L3 风险加权覆盖：' + `${ratioText(metrics['risk_coverage_weighted'])}`,
    `- L4 参数组合覆盖：${ratioText(metrics['tuple_coverage'])}`,
    `- 义务总数：${total}`,
    '- 状态计数：' +
      `已覆盖 ${intValue(summary['covered'])}，` +
      `点级覆盖 ${intValue(summary['point_covered'])}，` +
      `待确认 ${intValue(summary['pending'])}，` +
      `N/A ${intValue(summary['not_applicable'])}，` +
      `N/A 提议 ${intValue(summary['not_applicable_proposed'])}，` +
      `豁免 ${intValue(summary['waived'])}，` +
      `未覆盖 ${intValue(summary['uncovered'])}，` +
      `失效 ${intValue(summary['stale'])}`,
    '',
    '### 按 family 统计',
    '',
    '| family | 总数 | 已覆盖 | 点级 | 待确认 | N/A | 豁免 | 未覆盖 | 失效 |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  for (const [family, bucket] of _coverage_rows(summary['by_family'])) {
    lines.push(
      `| ${escapeCell(family)} | ${intValue(bucket['total'])} | ${intValue(bucket['covered'])} | ` +
        `${intValue(bucket['point_covered'])} | ${intValue(bucket['pending'])} | ` +
        `${intValue(bucket['not_applicable'])} | ${intValue(bucket['waived'])} | ` +
        `${intValue(bucket['uncovered'])} | ${intValue(bucket['stale'])} |`,
    );
  }

  lines.push(
    '',
    '### 按风险等级统计',
    '',
    '| 等级 | 总数 | 已覆盖 | 点级 | 待确认 | N/A | 豁免 | 未覆盖 | 失效 |',
    '|---|---|---|---|---|---|---|---|---|',
  );
  for (const [tier, bucket] of _coverage_rows(summary['by_risk_tier'], { sortAlphabetically: false })) {
    lines.push(
      `| ${escapeCell(tier)} | ${intValue(bucket['total'])} | ${intValue(bucket['covered'])} | ` +
        `${intValue(bucket['point_covered'])} | ${intValue(bucket['pending'])} | ` +
        `${intValue(bucket['not_applicable'])} | ${intValue(bucket['waived'])} | ` +
        `${intValue(bucket['uncovered'])} | ${intValue(bucket['stale'])} |`,
    );
  }

  const gaps = Array.isArray(ledger['gaps']) ? ledger['gaps'].filter(isDict) : [];
  lines.push('', '### 覆盖缺口', '');
  if (gaps.length > 0) {
    for (const gap of gaps) {
      lines.push(
        `- ${escapeCell(pyOr(gap['obligation_id'], ''))}` +
          `（${escapeCell(pyOr(gap['family'], ''))}/${escapeCell(pyOr(gap['risk_level'], ''))}）：` +
          `${escapeCell(pyOr(gap['status'], ''))} — ${escapeCell(pyOr(gap['reason'], ''))}`,
      );
    }
  } else {
    lines.push('无覆盖缺口。');
  }

  const obligations = Array.isArray(ledger['obligations'])
    ? ledger['obligations'].filter(isDict)
    : [];
  const waived = obligations.filter((obligation) => obligation['status'] === 'waived');
  lines.push('', '### 豁免清单', '');
  if (waived.length > 0) {
    for (const obligation of waived) {
      const disposition = isDict(obligation['disposition']) ? obligation['disposition'] : {};
      lines.push(
        `- ${escapeCell(pyOr(obligation['obligation_id'], ''))}` +
          `（${escapeCell(pyOr(obligation['risk_level'], ''))}）：` +
          `waiver ${escapeCell(pyOr(disposition['waiver_id'], ''))}，` +
          `到期 ${escapeCell(pyOr(disposition['expires_at'], ''))}`,
      );
    }
  } else {
    lines.push('无豁免。');
  }
  return lines;
}

export function render_document(artifacts: Obj, narrative: Obj | null = null): string {
  const requirements = rows(artifacts, 'requirement_ir', 'requirements');
  const rules = rows(artifacts, 'business_rule_ir', 'rules');
  const points = rows(artifacts, 'test_point_ir', 'test_points');
  const cases = rows(artifacts, 'test_case_ir', 'test_cases');
  const traceability = build_traceability(artifacts);

  const lines: string[] = [
    '# 测试设计报告',
    '',
    '> 本文档由 ATD 工具平面生成，只包含确定性章节。',
    '',
    '## 1. 测试目标与范围',
    '',
    `- 需求：${requirements.length} 条`,
    `- 业务规则：${rules.length} 条`,
    `- 测试点：${points.length} 个`,
    `- 测试用例：${cases.length} 个`,
    '',
    '## 2. 输入文档',
    '',
    '文档哈希见本次运行的 `inputs/manifest.json`。',
    '',
    '## 3. 需求',
    '',
    '| ID | 标题 | 优先级 | 可信度 |',
    '|---|---|---|---|',
  ];
  for (const requirement of requirements) {
    lines.push(
      `| ${escapeCell(pyOr(requirement['id'], ''))} | ${escapeCell(pyOr(requirement['title'], ''))} | ` +
        `${escapeCell(pyOr(requirement['priority'], ''))} | ${escapeCell(pyOr(requirement['trust_level'], ''))} |`,
    );
  }

  lines.push(
    '',
    '## 4. 业务规则',
    '',
    '| ID | 内容 |',
    '|---|---|',
  );
  for (const rule of rules) {
    lines.push(`| ${escapeCell(pyOr(rule['id'], ''))} | ${escapeCell(pyOr(rule['content'], ''))} |`);
  }

  lines.push(
    '',
    '## 5. 测试点',
    '',
    '| ID | 模块 | 类别 | 关联需求 |',
    '|---|---|---|---|',
  );
  for (const point of points) {
    const reqs = (pyOr(point['requirement_ids'], []) as any[]).map((item) => pyStr(item)).join(', ');
    lines.push(
      `| ${escapeCell(pyOr(point['id'], ''))} | ${escapeCell(pyOr(point['module'], ''))} | ` +
        `${escapeCell(pyOr(point['category'], ''))} | ${escapeCell(reqs)} |`,
    );
  }

  lines.push(
    '',
    '## 6. 测试用例',
    '',
    '| 用例 ID | 标题 | 优先级 | 预期结果 |',
    '|---|---|---|---|',
  );
  for (const testCase of cases) {
    const expected = (pyOr(testCase['expected_results'], []) as any[])
      .map((item) => escapeCell(item))
      .join('<br>');
    lines.push(
      `| ${escapeCell(pyOr(testCase['case_id'], ''))} | ${escapeCell(pyOr(testCase['title'], ''))} | ` +
        `${escapeCell(pyOr(testCase['priority'], ''))} | ${expected} |`,
    );
  }

  const coverage = traceability['coverage'];
  lines.push(
    '',
    '## 7. 需求覆盖矩阵',
    '',
    `- 已覆盖需求：${coverage['requirements']['covered']}/${coverage['requirements']['total']}`,
    `- 已覆盖测试点：${coverage['test_points']['covered']}/${coverage['test_points']['total']}`,
    `- 未覆盖需求：${(traceability['uncovered_requirements'] as any[]).join(', ') || '无'}`,
    `- 孤儿测试用例：${(traceability['orphans']['test_cases'] as any[]).join(', ') || '无'}`,
  );

  let section = 8;
  lines.push('', `## ${section}. 覆盖义务`, '');
  lines.push(..._coverage_section_lines(artifacts, traceability));
  section += 1;

  if (narrative) {
    lines.push(
      '',
      `## ${section}. 装配说明`,
      '',
      '### 策略理由',
      '',
      pyStr(pyOr(narrative['strategy_rationale'], '')),
      '',
      '### 风险摘要',
      '',
      pyStr(pyOr(narrative['risk_summary'], '')),
      '',
      '### 覆盖摘要',
      '',
      pyStr(pyOr(narrative['coverage_summary'], '')),
      '',
      '### 质量摘要',
      '',
      pyStr(pyOr(narrative['quality_summary'], '')),
    );
    section += 1;
  }

  lines.push(
    '',
    `## ${section}. 待定项`,
    '',
    '未决问题见需求质量报告和冲突 IR。',
  );
  const pendingItems = narrative ? pyOr(narrative['pending_items'], []) : [];
  if (Array.isArray(pendingItems) && pendingItems.length > 0) {
    lines.push('');
    for (const item of pendingItems) lines.push(`- ${escapeCell(item)}`);
  }

  section += 1;
  lines.push(
    '',
    `## ${section}. 评审报告`,
    '',
    '见 `artifacts/review-report.json`。',
  );

  section += 1;
  lines.push(
    '',
    `## ${section}. 版本与变更记录`,
    '',
    '版本：M3 基线。变更历史：首次运行。',
    '',
  );
  return lines.join('\n');
}
