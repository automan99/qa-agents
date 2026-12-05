import type { CapabilitiesView } from '../../api/types';

export type Pipeline = CapabilitiesView['pipelines'][number];
export type PipelinePhase = Pipeline['phases'][number];

export interface GateDetail {
  name: string;
  description: string;
}

export const PIPELINE_META: Record<string, { title: string }> = {
  'first-design': { title: '首次设计' },
  change: { title: '变更设计' },
};

export const PIPELINE_ORDER: Record<string, number> = {
  'first-design': 0,
  change: 1,
};

export const PHASE_LABELS: Record<string, string> = {
  'requirement-analysis': '需求分析',
  'experience-retrieval': '经验检索',
  'test-strategy': '测试策略',
  'test-modeling': '测试建模',
  'coverage-obligation-generation': '覆盖义务生成',
  'test-point-design': '测试点设计',
  'module-case-design': '模块用例设计',
  'risk-exploration': '风险探索',
  'coverage-reconciliation': '覆盖义务调和',
  'coverage-risk-merge': '覆盖风险合并',
  'independent-review': '独立评审',
  'document-assembly': '文档装配',
  'document-diff': '文档差异',
  'semantic-change-analysis': '语义变更分析',
  'impact-analysis': '影响分析',
  'coverage-revalidation': '覆盖复验',
  'affected-asset-planning': '受影响资产规划',
  'incremental-design': '增量设计',
  'change-set-build': '变更集构建',
  'regression-review': '回归评审',
  'document-render': '文档渲染',
  'baseline-publish': '基线发布',
};

export const PHASE_JOBS: Record<string, string> = {
  'requirement-analysis': '拆分需求、抽取业务规则',
  'experience-retrieval': '检索历史缺陷与黄金用例',
  'test-strategy': '声明覆盖目标与风险分层',
  'test-modeling': '构建流程、状态与决策模型',
  'test-point-design': '按覆盖义务产出测试点',
  'module-case-design': '按模块生成用例与证据',
  'risk-exploration': '识别异常、并发与一致性风险',
  'independent-review': '双推导评审，查遗漏与证据',
  'document-assembly': '组装文档并补齐追溯',
  'coverage-obligation-generation': '从结构事实生成覆盖义务',
  'coverage-reconciliation': '合并用例与评审员义务',
  'coverage-risk-merge': '合并风险义务并核对闭环',
  'coverage-revalidation': '复验变更后的覆盖义务',
  'change-set-build': '汇总增量变更集与追溯',
  'document-render': '渲染验收测试设计文档',
  'document-diff': '解析新旧文档并输出差异',
  'semantic-change-analysis': '分类语义变更并记录前后值',
  'impact-analysis': '沿追溯图传播影响，限制深度',
  'affected-asset-planning': '列出需要更新的测试资产',
  'incremental-design': '只更新受影响资产，保留 ID',
  'regression-review': '验证未受影响资产保持不变',
  'baseline-publish': '生成不可变基线并封存',
};

export const GATE_DETAILS: Record<string, GateDetail> = {
  G1: { name: '需求质量', description: '无未解决歧义，来源可追溯' },
  G2: { name: '策略覆盖', description: '目标完整，不低于下限' },
  G3: { name: '覆盖义务', description: '义务台账完整，全部已处置' },
  G4: { name: '独立评审', description: '评审通过，证据与豁免有效' },
  G5: { name: '发布批准', description: '文档可发布，生命周期完整' },
  'C-G1': { name: '变更可信', description: '变更事实完整，冲突已标记' },
  'C-G4': { name: '回归通过', description: '无回归，未受影响资产已验证' },
};

/** 汇合到同一依赖集合的相邻阶段视为并行（例如 A6 / A7）。 */
export function parallelPhaseIds(phases: PipelinePhase[]): Set<string> {
  const byDependency = new Map<string, string[]>();
  for (const phase of phases) {
    const dependencies = [...phase.dependsOn].sort();
    if (dependencies.length === 0) continue;
    const key = dependencies.join('\u0000');
    const list = byDependency.get(key) ?? [];
    list.push(phase.id);
    byDependency.set(key, list);
  }
  const parallel = new Set<string>();
  for (const ids of byDependency.values()) {
    if (ids.length > 1) {
      for (const id of ids) parallel.add(id);
    }
  }
  return parallel;
}

export function uniqueGates(phases: PipelinePhase[]): string[] {
  const seen = new Set<string>();
  const gates: string[] = [];
  for (const phase of phases) {
    for (const gate of phase.gates) {
      if (!seen.has(gate)) {
        seen.add(gate);
        gates.push(gate);
      }
    }
  }
  return gates;
}
