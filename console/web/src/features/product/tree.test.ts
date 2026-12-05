import { describe, expect, it } from 'vitest';
import { buildProductTree, filterCases } from './tree';
import type { ProductCaseSummary, RequirementSummary } from '../../api/types';

const requirement = (id: string, caseCount: number): RequirementSummary => ({
  id,
  name: id.split('/').pop() ?? id,
  caseCount,
  draftCount: null,
  publishedCount: null,
  scriptCount: 0,
  unlinkedScriptCount: 0,
  designFileCount: 0,
  hasDesign: false,
  lastCommit: null,
  uncommitted: false,
  linkedRun: null,
});

const testCase = (id: string, modulePath: string): ProductCaseSummary => ({
  id,
  caseCode: id,
  title: id,
  modulePath,
  caseType: '功能用例',
  priority: 'Level1',
  testMethod: '—',
  status: null,
  tags: [],
  file: `cases/交易/订单退款/${id}.yaml`,
  legacy: false,
});

describe('buildProductTree', () => {
  it('groups requirements by category and modules under the selected requirement', () => {
    const tree = buildProductTree(
      [requirement('交易/订单退款', 2), requirement('会员/等级体系', 1)],
      [testCase('TC-1', '退款流程/全额退款'), testCase('TC-2', '退款金额')],
      'cases',
    );
    expect(tree.label).toBe('cases/');
    expect(tree.count).toBe(3);
    const trade = tree.children.find((node) => node.label === '交易');
    expect(trade?.count).toBe(2);
    expect(trade?.children[0].requirementId).toBe('交易/订单退款');
    expect(trade?.children[0].children[0].label).toBe('退款流程');
    expect(trade?.children[0].children[0].count).toBe(1);
  });

  it('supports requirements at the cases root', () => {
    const tree = buildProductTree([requirement('订单退款', 1)], [], 'cases');
    expect(tree.children[0].requirementId).toBe('订单退款');
    expect(tree.children[0].label).toBe('订单退款');
  });
});

describe('filterCases', () => {
  it('matches id, title, and module path case-insensitively', () => {
    const cases = [
      testCase('TC-RF-001', '退款流程'),
      { ...testCase('TC-PAY-002', '支付超时'), title: '支付失败' },
    ];
    expect(filterCases(cases, 'tc-rf')).toHaveLength(1);
    expect(filterCases(cases, '支付')).toHaveLength(1);
    expect(filterCases(cases, '退款')).toHaveLength(1);
    expect(filterCases(cases, '')).toHaveLength(2);
  });
});
