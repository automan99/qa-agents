import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { mergeReviewerObligations, review_obligation_merge_key } from '../coverage.js';
import { readJson, runCli, tempDir } from './helpers.js';

type Obj = Record<string, any>;

function ledgerWith(obligations: Obj[]): Obj {
  return { obligations, summary: {}, gaps: [] };
}

function catalogRow(overrides: Obj): Obj {
  return {
    origin: 'catalog',
    risk_level: 'HIGH',
    required_evidence: [{ field: 'test_point_id', match: 'present' }],
    source_refs: [{ document: 'catalog' }],
    status: 'uncovered',
    covered_by: { test_point_ids: [], test_case_ids: [] },
    disposition: null,
    ...overrides,
  };
}

function reviewRow(overrides: Obj): Obj {
  return {
    risk_level: 'HIGH',
    required_evidence: [{ field: 'test_point_id', match: 'present' }],
    source_refs: [{ document: 'review' }],
    rationale: 'independent review',
    ...overrides,
  };
}

function mergeStats(
  ledger: Obj,
  review: Obj,
  options: Obj = {},
): { merged: Obj; stats: Obj } {
  let stats: Obj = {};
  const merged = mergeReviewerObligations(ledger, review, {
    ...options,
    onResult: (result: Obj) => {
      stats = result;
    },
  });
  return { merged, stats };
}

test('reviewer requirement merges into equivalent catalog obligation', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-REQUIREMENT-b7cc16ac3dc8',
        family: 'requirement',
        dimension_id: 'REQ',
        coverage_item: 'requirement',
        target: { type: 'requirement', id: 'REQ-AUTH-001' },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-REQUIREMENT-REQ-AUTH-001',
          family: 'requirement',
          dimension_id: 'REQ',
          coverage_item: 'requirement',
          target: { requirement_id: 'REQ-AUTH-001' },
        }),
      ],
    },
  );
  assert.equal(stats['added'], 0);
  assert.equal(stats['merged'], 1);
  assert.equal(merged['obligations'].length, 1);
  const row = merged['obligations'][0];
  assert.equal(row['obligation_id'], 'COB-REQUIREMENT-b7cc16ac3dc8');
  assert.deepEqual(row['source_refs'], [
    { document: 'catalog' },
    { document: 'review' },
  ]);
  assert.equal(stats['id_map']['COB-REQUIREMENT-REQ-AUTH-001'], 'COB-REQUIREMENT-b7cc16ac3dc8');
});

test('reviewer permission self owner merges with catalog owner', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-PERMISSION-61eaef04919e',
        family: 'permission',
        dimension_id: 'DENY',
        coverage_item: 'deny',
        target: {
          type: 'permission',
          id: 'TM-AUTH-ROLE-001',
          role: '账号所有者（终端用户）',
          action: '解锁',
          owner: 'owner',
        },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-PERMISSION-DENY-USER-UNLOCK',
          family: 'permission',
          dimension_id: 'DENY',
          coverage_item: 'deny',
          target: {
            role: '账号所有者（终端用户）',
            action: '解锁',
            owner: 'self',
          },
        }),
      ],
    },
  );
  assert.equal(stats['added'], 0);
  assert.equal(stats['merged'], 1);
  assert.equal(merged['obligations'].length, 1);
  assert.equal(
    merged['obligations'][0]['obligation_id'],
    'COB-PERMISSION-61eaef04919e',
  );
});

test('reviewer decision rule_id merges with catalog decision rule', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-DECISION-ab91d3599c2a',
        family: 'decision',
        dimension_id: 'RULE',
        coverage_item: 'rule',
        target: {
          type: 'decision',
          id: 'TM-AUTH-DECISION-001',
          rule: 'R-DT-01',
        },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-DECISION-R-DT-01',
          family: 'decision',
          dimension_id: 'RULE',
          coverage_item: 'rule',
          target: {
            rule_id: 'R-DT-01',
            lock_state: 'locked',
            time_vs_expiry: 'before',
            credential: '*',
          },
        }),
      ],
    },
  );
  assert.equal(stats['added'], 0);
  assert.equal(stats['merged'], 1);
  assert.equal(merged['obligations'].length, 1);
  assert.equal(merged['obligations'][0]['obligation_id'], 'COB-DECISION-ab91d3599c2a');
});

test('genuinely new interface, security and time obligations are added', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-REQUIREMENT-b7cc16ac3dc8',
        family: 'requirement',
        dimension_id: 'REQ',
        coverage_item: 'requirement',
        target: { type: 'requirement', id: 'REQ-AUTH-001' },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-INTERFACE-ERROR-BODY-ACCOUNT-LOCKED',
          family: 'interface',
          dimension_id: 'ERROR-BODY',
          coverage_item: 'error_body',
          target: { operation: 'login', status_code: 429, body_code: 'ACCOUNT_LOCKED' },
        }),
        reviewRow({
          obligation_id: 'COB-SECURITY-ERROR-LEAK',
          family: 'security',
          dimension_id: 'ERROR-LEAK',
          coverage_item: 'error_leak',
          target: { response: '429_or_generic_failure', aspect: 'no_internal_details' },
        }),
        reviewRow({
          obligation_id: 'COB-TIME-DST',
          family: 'time',
          dimension_id: 'DST',
          coverage_item: 'dst',
          target: { field: 'lock_expires_at', aspect: 'dst_transition', duration: '30m' },
        }),
      ],
    },
  );
  assert.equal(stats['added'], 3);
  assert.equal(stats['merged'], 0);
  assert.equal(merged['obligations'].length, 4);
  const bySlug: Record<string, Obj> = {};
  for (const row of merged['obligations']) {
    if (row['reviewer_obligation_id']) bySlug[row['reviewer_obligation_id']] = row;
  }
  for (const [slug, family] of [
    ['COB-INTERFACE-ERROR-BODY-ACCOUNT-LOCKED', 'INTERFACE'],
    ['COB-SECURITY-ERROR-LEAK', 'SECURITY'],
    ['COB-TIME-DST', 'TIME'],
  ]) {
    const row = bySlug[slug];
    assert.ok(row, `missing appended row ${slug}`);
    assert.equal(row['origin'], 'reviewer');
    assert.equal(row['status'], 'uncovered');
    assert.match(row['obligation_id'], new RegExp(`^COB-${family}-[0-9a-f]{12}$`));
    assert.notEqual(row['obligation_id'], slug);
  }
});

test('merge keeps the higher risk tier and records a conflict', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-REQUIREMENT-b7cc16ac3dc8',
        family: 'requirement',
        dimension_id: 'REQ',
        coverage_item: 'requirement',
        target: { type: 'requirement', id: 'REQ-AUTH-001' },
        risk_level: 'MEDIUM',
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-REQUIREMENT-REQ-AUTH-001',
          family: 'requirement',
          dimension_id: 'REQ',
          coverage_item: 'requirement',
          target: { requirement_id: 'REQ-AUTH-001' },
          risk_level: 'HIGH',
        }),
      ],
    },
  );
  assert.equal(stats['merged'], 1);
  assert.equal(stats['conflicts'], 1);
  assert.equal(stats['rows'][0]['conflict'], true);
  assert.equal(merged['obligations'].length, 1);
  assert.equal(merged['obligations'][0]['risk_level'], 'HIGH');
});

test('re-running the same review artifact is idempotent', () => {
  const ledger = ledgerWith([
    catalogRow({
      obligation_id: 'COB-REQUIREMENT-b7cc16ac3dc8',
      family: 'requirement',
      dimension_id: 'REQ',
      coverage_item: 'requirement',
      target: { type: 'requirement', id: 'REQ-AUTH-001' },
    }),
  ]);
  const review = {
    obligations: [
      reviewRow({
        obligation_id: 'COB-REQUIREMENT-REQ-AUTH-001',
        family: 'requirement',
        dimension_id: 'REQ',
        coverage_item: 'requirement',
        target: { requirement_id: 'REQ-AUTH-001' },
      }),
      reviewRow({
        obligation_id: 'COB-STATE-STATE-LOCKED',
        family: 'state',
        dimension_id: 'STATE',
        coverage_item: 'state',
        target: { state: 'locked', observable: '任何登录返回 429/ACCOUNT_LOCKED' },
      }),
    ],
  };
  const first = mergeStats(ledger, review);
  assert.equal(first.stats['added'], 1);
  const second = mergeStats(first.merged, review);
  assert.equal(second.stats['added'], 0);
  assert.equal(second.stats['merged'], 2);
  assert.equal(second.merged['obligations'].length, first.merged['obligations'].length);
});

function warningFor(stats: Obj, slug: string): Obj | undefined {
  return (stats['warnings'] as Obj[]).find(
    (warning) => warning['reviewer_obligation_id'] === slug,
  );
}

function rowById(merged: Obj): Record<string, Obj> {
  const rows: Record<string, Obj> = {};
  for (const row of merged['obligations']) rows[row['obligation_id']] = row;
  return rows;
}

test('acceptance criterion index/text and MISSING merge when slot is unique', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-REQUIREMENT-edf842738765',
        family: 'requirement',
        dimension_id: 'AC',
        coverage_item: 'acceptance_criterion',
        target: { type: 'acceptance_criterion', id: 'REQ-AUTH-001', index: 0 },
      }),
      catalogRow({
        obligation_id: 'COB-REQUIREMENT-7a5d502e5240',
        family: 'requirement',
        dimension_id: 'AC',
        coverage_item: 'acceptance_criterion',
        target: { type: 'requirement', id: 'REQ-AUTH-005' },
      }),
      // 同一需求有两个 AC 目录行时不可凭 index/text 单侧缺失判定等价。
      catalogRow({
        obligation_id: 'COB-REQUIREMENT-ac-two-0',
        family: 'requirement',
        dimension_id: 'AC',
        coverage_item: 'acceptance_criterion',
        target: { type: 'acceptance_criterion', id: 'REQ-AUTH-002', index: 0 },
      }),
      catalogRow({
        obligation_id: 'COB-REQUIREMENT-ac-two-1',
        family: 'requirement',
        dimension_id: 'AC',
        coverage_item: 'acceptance_criterion',
        target: { type: 'acceptance_criterion', id: 'REQ-AUTH-002', index: 1 },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-REQUIREMENT-AC-AUTH-001',
          family: 'requirement',
          dimension_id: 'AC',
          coverage_item: 'acceptance_criterion',
          target: {
            requirement_id: 'REQ-AUTH-001',
            acceptance_criterion: '4 次不锁、第 5 次锁定',
          },
        }),
        reviewRow({
          obligation_id: 'COB-REQUIREMENT-AC-AUTH-005-MISSING',
          family: 'requirement',
          dimension_id: 'AC',
          coverage_item: 'acceptance_criterion',
          target: { requirement_id: 'REQ-AUTH-005', acceptance_criterion: 'MISSING' },
        }),
        reviewRow({
          obligation_id: 'COB-REQUIREMENT-AC-AUTH-002',
          family: 'requirement',
          dimension_id: 'AC',
          coverage_item: 'acceptance_criterion',
          target: {
            requirement_id: 'REQ-AUTH-002',
            acceptance_criterion: '31 分钟后正确密码登录成功',
          },
        }),
      ],
    },
  );
  assert.equal(stats['merged'], 2);
  assert.equal(stats['added'], 1);
  const rows = rowById(merged);
  assert.ok(rows['COB-REQUIREMENT-edf842738765']);
  assert.ok(rows['COB-REQUIREMENT-7a5d502e5240']);
  const ambiguous = warningFor(stats, 'COB-REQUIREMENT-AC-AUTH-002');
  assert.equal(ambiguous?.['type'], 'potential_duplicate');
  assert.deepEqual(ambiguous?.['candidate_obligation_ids'], [
    'COB-REQUIREMENT-ac-two-0',
    'COB-REQUIREMENT-ac-two-1',
  ]);
});

test('state node and round-trip merge; transition_invalid records dimension conflict', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-STATE-e058c78f28a7',
        family: 'state',
        dimension_id: 'STATE',
        coverage_item: 'state',
        target: { type: 'state', id: 'TM-AUTH-STATE-001', state: 'active' },
      }),
      catalogRow({
        obligation_id: 'COB-STATE-e35a7cdfef7f',
        family: 'state',
        dimension_id: 'STATE',
        coverage_item: 'state',
        target: { type: 'state', id: 'TM-AUTH-STATE-001', state: 'locked' },
      }),
      catalogRow({
        obligation_id: 'COB-STATE-0b5c2c34c7d6',
        family: 'state',
        dimension_id: 'ROUND-TRIP',
        coverage_item: 'round_trip',
        target: {
          type: 'state',
          id: 'TM-AUTH-STATE-001',
          from: 'active',
          to: 'active',
          round_trip: true,
        },
      }),
      catalogRow({
        obligation_id: 'COB-STATE-80dc3c67f1d7',
        family: 'state',
        dimension_id: 'GUARD',
        coverage_item: 'guard',
        target: {
          type: 'state',
          id: 'TM-AUTH-STATE-001',
          from: 'locked',
          to: 'locked',
          event: 'password_success',
          transition: 'IT-ST-01',
        },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-STATE-STATE-ACTIVE',
          family: 'state',
          dimension_id: 'STATE',
          coverage_item: 'state',
          target: { state: 'active', observable: '登录进入凭证校验' },
        }),
        reviewRow({
          obligation_id: 'COB-STATE-STATE-LOCKED',
          family: 'state',
          dimension_id: 'STATE',
          coverage_item: 'state',
          target: { state: 'locked', observable: '任何登录返回 429' },
        }),
        reviewRow({
          obligation_id: 'COB-STATE-ROUND-TRIP',
          family: 'state',
          dimension_id: 'ROUND-TRIP',
          coverage_item: 'round_trip',
          target: {
            from_state: 'active',
            to_state: 'active',
            path: 'active→locked→(expiry)active→locked',
          },
        }),
        reviewRow({
          obligation_id: 'COB-STATE-TRANS-IT-ST-01',
          family: 'state',
          dimension_id: 'TRANS-INVALID',
          coverage_item: 'transition_invalid',
          target: {
            from_state: 'locked',
            event: 'password_success',
            to_state: 'locked',
            guard: 'now<lock_expires_at',
          },
        }),
      ],
    },
  );
  assert.equal(stats['merged'], 3);
  assert.equal(stats['added'], 1);
  const rows = rowById(merged);
  assert.ok(rows['COB-STATE-e058c78f28a7']);
  assert.ok(rows['COB-STATE-e35a7cdfef7f']);
  assert.ok(rows['COB-STATE-0b5c2c34c7d6']);
  const conflict = warningFor(stats, 'COB-STATE-TRANS-IT-ST-01');
  assert.equal(conflict?.['type'], 'dimension_conflict');
  assert.deepEqual(conflict?.['candidate_obligation_ids'], [
    'COB-STATE-80dc3c67f1d7',
  ]);
});

test('permission generic slots merge while ALLOW flags a DENY intent conflict', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-PERMISSION-2ecde5eb3468',
        family: 'permission',
        dimension_id: 'ESCALATION',
        coverage_item: 'escalation',
        target: { type: 'permission', id: 'TM-AUTH-ROLE-001' },
      }),
      catalogRow({
        obligation_id: 'COB-PERMISSION-11cf3f70279d',
        family: 'permission',
        dimension_id: 'UNAUTHENTICATED',
        coverage_item: 'unauthenticated',
        target: { type: 'permission', id: 'TM-AUTH-ROLE-001' },
      }),
      catalogRow({
        obligation_id: 'COB-PERMISSION-6432337d7443',
        family: 'permission',
        dimension_id: 'DENY',
        coverage_item: 'deny',
        target: {
          type: 'permission',
          id: 'TM-AUTH-ROLE-001',
          role: '内置管理员',
          action: '解锁',
          owner: 'any',
        },
      }),
      catalogRow({
        obligation_id: 'COB-PERMISSION-64dc3220f126',
        family: 'permission',
        dimension_id: 'DENY',
        coverage_item: 'deny',
        target: {
          type: 'permission',
          id: 'TM-AUTH-ROLE-001',
          role: '账号所有者（终端用户）',
          action: '登录尝试',
          owner: 'owner',
        },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-PERMISSION-ESCALATION',
          family: 'permission',
          dimension_id: 'ESCALATION',
          coverage_item: 'escalation',
          target: {
            role: '账号所有者（终端用户）',
            action: '解锁',
            attempt: 'admin_action',
          },
        }),
        reviewRow({
          obligation_id: 'COB-PERMISSION-UNAUTHENTICATED',
          family: 'permission',
          dimension_id: 'UNAUTHENTICATED',
          coverage_item: 'unauthenticated',
          target: { role: '未认证', action: '解锁' },
        }),
        reviewRow({
          obligation_id: 'COB-PERMISSION-DENY-ADMIN-ACTIVE',
          family: 'permission',
          dimension_id: 'DENY',
          coverage_item: 'deny',
          target: {
            role: '内置管理员',
            action: '解锁',
            target_state: 'active',
          },
        }),
        reviewRow({
          obligation_id: 'COB-PERMISSION-ALLOW-USER-LOGIN',
          family: 'permission',
          dimension_id: 'ALLOW',
          coverage_item: 'allow',
          target: {
            role: '账号所有者（终端用户）',
            action: '登录尝试',
            owner: 'self',
          },
        }),
      ],
    },
  );
  assert.equal(stats['merged'], 3);
  assert.equal(stats['added'], 1);
  const rows = rowById(merged);
  assert.ok(rows['COB-PERMISSION-2ecde5eb3468']);
  assert.ok(rows['COB-PERMISSION-11cf3f70279d']);
  assert.ok(rows['COB-PERMISSION-6432337d7443']);
  const conflict = warningFor(stats, 'COB-PERMISSION-ALLOW-USER-LOGIN');
  assert.equal(conflict?.['type'], 'intent_conflict');
  assert.deepEqual(conflict?.['candidate_obligation_ids'], [
    'COB-PERMISSION-64dc3220f126',
  ]);
});

test('decision IMPOSSIBLE merges into the unique generic slot', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-DECISION-3e4d0c1c831b',
        family: 'decision',
        dimension_id: 'IMPOSSIBLE',
        coverage_item: 'impossible',
        target: { type: 'decision', id: 'TM-AUTH-DECISION-001' },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-DECISION-IMPOSSIBLE',
          family: 'decision',
          dimension_id: 'IMPOSSIBLE',
          coverage_item: 'impossible',
          target: { combos: ['a', 'b', 'c'] },
        }),
        reviewRow({
          obligation_id: 'COB-DECISION-CONFLICT',
          family: 'decision',
          dimension_id: 'CONFLICT',
          coverage_item: 'conflict',
          target: { pairs: ['R-DT-01/R-DT-05'] },
        }),
      ],
    },
  );
  assert.equal(stats['merged'], 1);
  assert.equal(stats['added'], 1);
  assert.ok(rowById(merged)['COB-DECISION-3e4d0c1c831b']);
  const missing = warningFor(stats, 'COB-DECISION-CONFLICT');
  assert.equal(missing?.['type'], 'no_catalog_slot');
});

test('data entity aliases merge CRUD and AUDIT obligations', () => {
  const aliases = {
    'ENTITY-AUDIT-LOG': '安全审计日志',
    'ENTITY-LOCK-STATE': '账号锁定状态与失败计数',
  };
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-DATA-a781af542cc1',
        family: 'data',
        dimension_id: 'CRUD',
        coverage_item: 'delete',
        target: { type: 'data_entity', id: '安全审计日志', entity: '安全审计日志' },
      }),
      catalogRow({
        obligation_id: 'COB-DATA-a06477946930',
        family: 'data',
        dimension_id: 'CRUD',
        coverage_item: 'read',
        target: { type: 'data_entity', id: '安全审计日志', entity: '安全审计日志' },
      }),
      catalogRow({
        obligation_id: 'COB-DATA-123bc50e7557',
        family: 'data',
        dimension_id: 'CRUD',
        coverage_item: 'update',
        target: { type: 'data_entity', id: '安全审计日志', entity: '安全审计日志' },
      }),
      catalogRow({
        obligation_id: 'COB-DATA-27beb4e80f16',
        family: 'data',
        dimension_id: 'AUDIT',
        coverage_item: 'audit',
        target: { type: 'data_entity', id: '安全审计日志', entity: '安全审计日志' },
      }),
      catalogRow({
        obligation_id: 'COB-DATA-71ac0d7973a3',
        family: 'data',
        dimension_id: 'CRUD',
        coverage_item: 'create',
        target: {
          type: 'data_entity',
          id: '账号锁定状态与失败计数',
          entity: '账号锁定状态与失败计数',
        },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-DATA-CRUD-DELETE-MISSING',
          family: 'data',
          dimension_id: 'CRUD',
          coverage_item: 'delete',
          target: { entity: 'ENTITY-AUDIT-LOG', aspect: 'deletion' },
        }),
        reviewRow({
          obligation_id: 'COB-DATA-CRUD-READ-MISSING',
          family: 'data',
          dimension_id: 'CRUD',
          coverage_item: 'read',
          target: { entity: 'ENTITY-AUDIT-LOG', aspect: 'read_entry' },
        }),
        reviewRow({
          obligation_id: 'COB-DATA-CRUD-UPDATE-MISSING',
          family: 'data',
          dimension_id: 'CRUD',
          coverage_item: 'update',
          target: { entity: 'ENTITY-AUDIT-LOG', aspect: 'immutability' },
        }),
        reviewRow({
          obligation_id: 'COB-DATA-AUDIT-LOCK',
          family: 'data',
          dimension_id: 'AUDIT',
          coverage_item: 'audit',
          target: { entity: 'ENTITY-AUDIT-LOG', event_type: 'lock' },
        }),
        reviewRow({
          obligation_id: 'COB-DATA-AUDIT-ADMIN-UNLOCK',
          family: 'data',
          dimension_id: 'AUDIT',
          coverage_item: 'audit',
          target: {
            entity: 'ENTITY-AUDIT-LOG',
            event_type: 'unlock',
            actor: '内置管理员',
          },
        }),
        reviewRow({
          obligation_id: 'COB-DATA-CRUD-CREATE',
          family: 'data',
          dimension_id: 'CRUD',
          coverage_item: 'create',
          target: { entity: 'ENTITY-LOCK-STATE', key: 'account_identifier' },
        }),
      ],
    },
    { entityAliases: aliases },
  );
  assert.equal(stats['merged'], 6);
  assert.equal(stats['added'], 0);
  assert.equal(merged['obligations'].length, 5);
});

test('ambiguous data targets stay added with explicit warnings', () => {
  const aliases = {
    'ENTITY-AUDIT-LOG': '安全审计日志',
    'ENTITY-LOCK-STATE': '账号锁定状态与失败计数',
  };
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-DATA-transaction-audit',
        family: 'data',
        dimension_id: 'TRANSACTION',
        coverage_item: 'transaction',
        target: { type: 'data_entity', id: '安全审计日志', entity: '安全审计日志' },
      }),
      catalogRow({
        obligation_id: 'COB-DATA-transaction-account',
        family: 'data',
        dimension_id: 'TRANSACTION',
        coverage_item: 'transaction',
        target: { type: 'data_entity', id: '账号', entity: '账号' },
      }),
      catalogRow({
        obligation_id: 'COB-DATA-transaction-lock',
        family: 'data',
        dimension_id: 'TRANSACTION',
        coverage_item: 'transaction',
        target: {
          type: 'data_entity',
          id: '账号锁定状态与失败计数',
          entity: '账号锁定状态与失败计数',
        },
      }),
      catalogRow({
        obligation_id: 'COB-DATA-eaf779bd633f',
        family: 'data',
        dimension_id: 'CONSTRAINT',
        coverage_item: 'required',
        target: {
          type: 'data_entity',
          id: '账号锁定状态与失败计数',
          entity: '账号锁定状态与失败计数',
        },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-DATA-TRANSACTION',
          family: 'data',
          dimension_id: 'TRANSACTION',
          coverage_item: 'transaction',
          target: { operation: 'lock_or_unlock_state_plus_audit', atomicity: 'undefined' },
        }),
        reviewRow({
          obligation_id: 'COB-DATA-RETENTION',
          family: 'data',
          dimension_id: 'RETENTION',
          coverage_item: 'retention',
          target: { entities: ['ENTITY-AUDIT-LOG', 'ENTITY-LOCK-STATE'] },
        }),
        reviewRow({
          obligation_id: 'COB-DATA-CONSTRAINT-CONSISTENCY',
          family: 'data',
          dimension_id: 'CONSTRAINT',
          coverage_item: 'consistency',
          target: {
            entity: 'ENTITY-LOCK-STATE',
            fields: ['state', 'consecutive_failures'],
          },
        }),
      ],
    },
    { entityAliases: aliases },
  );
  assert.equal(stats['merged'], 0);
  assert.equal(stats['added'], 3);
  const transaction = warningFor(stats, 'COB-DATA-TRANSACTION');
  assert.equal(transaction?.['type'], 'ambiguous_entity');
  assert.equal((transaction?.['candidate_obligation_ids'] as string[]).length, 3);
  const retention = warningFor(stats, 'COB-DATA-RETENTION');
  assert.equal(retention?.['type'], 'ambiguous_entity');
  const constraint = warningFor(stats, 'COB-DATA-CONSTRAINT-CONSISTENCY');
  assert.equal(constraint?.['type'], 'coverage_item_mismatch');
  assert.deepEqual(constraint?.['candidate_obligation_ids'], [
    'COB-DATA-eaf779bd633f',
  ]);
});

test('functional partitions and exception failure modes are flagged, not merged', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-FUNCTIONAL-c49a207b6e01',
        family: 'functional',
        dimension_id: 'EP-INVALID',
        coverage_item: 'invalid_partition',
        target: { type: 'requirement', id: 'REQ-AUTH-001' },
      }),
      catalogRow({
        obligation_id: 'COB-FUNCTIONAL-297ce9af5fd4',
        family: 'functional',
        dimension_id: 'EP-INVALID',
        coverage_item: 'invalid_partition',
        target: { type: 'requirement', id: 'REQ-AUTH-002' },
      }),
      catalogRow({
        obligation_id: 'COB-EXCEPTION-6c2239aaa5e5',
        family: 'exception',
        dimension_id: 'NULL',
        coverage_item: 'null',
        target: { type: 'business_rule', id: 'BR-AUTH-001' },
      }),
      catalogRow({
        obligation_id: 'COB-EXCEPTION-87241a38875f',
        family: 'exception',
        dimension_id: 'NULL',
        coverage_item: 'null',
        target: { type: 'business_rule', id: 'BR-AUTH-002' },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-FUNCTIONAL-EP-INVALID-UNKNOWN',
          family: 'functional',
          dimension_id: 'EP-INVALID',
          coverage_item: 'invalid_partition',
          target: { account_exists: false, credential: 'invalid' },
        }),
        reviewRow({
          obligation_id: 'COB-EXCEPTION-NULL-MISSING',
          family: 'exception',
          dimension_id: 'NULL',
          coverage_item: 'null',
          target: { input: 'account_id|password', value_kind: 'null|empty|absent' },
        }),
      ],
    },
  );
  assert.equal(stats['merged'], 0);
  assert.equal(stats['added'], 2);
  const functional = warningFor(stats, 'COB-FUNCTIONAL-EP-INVALID-UNKNOWN');
  assert.equal(functional?.['type'], 'potential_duplicate');
  assert.deepEqual(functional?.['candidate_obligation_ids'], [
    'COB-FUNCTIONAL-297ce9af5fd4',
    'COB-FUNCTIONAL-c49a207b6e01',
  ]);
  const exception = warningFor(stats, 'COB-EXCEPTION-NULL-MISSING');
  assert.equal(exception?.['type'], 'potential_duplicate');
  assert.equal((exception?.['candidate_obligation_ids'] as string[]).length, 2);
});

test('review artifact rewrite records canonical ids and keeps reviewer slugs', async (t) => {
  const temp = await tempDir(t);
  const run = join(temp.path, 'run');
  const artifacts = join(run, 'artifacts');
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-T',
      project_id: 'P',
      task_id: 'T',
      created_at: '2026-12-07T00:00:00Z',
    }),
    'utf8',
  );
  writeFileSync(
    join(artifacts, 'coverage-obligation-ir.json'),
    JSON.stringify({
      artifact_type: 'coverage_obligation_ir',
      artifact_id: 'COB-IR-RUN-T',
      obligations: [
        catalogRow({
          obligation_id: 'COB-REQUIREMENT-b7cc16ac3dc8',
          family: 'requirement',
          dimension_id: 'REQ',
          coverage_item: 'requirement',
          target: { type: 'requirement', id: 'REQ-AUTH-001' },
        }),
      ],
      summary: {},
      gaps: [],
    }),
    'utf8',
  );
  const input = join(temp.path, 'review-in.json');
  writeFileSync(
    input,
    JSON.stringify({
      obligations: [
        reviewRow({
          obligation_id: 'COB-REQUIREMENT-REQ-AUTH-001',
          family: 'requirement',
          dimension_id: 'REQ',
          coverage_item: 'requirement',
          target: { requirement_id: 'REQ-AUTH-001' },
        }),
        reviewRow({
          obligation_id: 'COB-INTERFACE-ERROR-BODY-ACCOUNT-LOCKED',
          family: 'interface',
          dimension_id: 'ERROR-BODY',
          coverage_item: 'error_body',
          target: { operation: 'login', status_code: 429, body_code: 'ACCOUNT_LOCKED' },
        }),
      ],
    }),
    'utf8',
  );

  const result = await runCli(['review-obligations', '--run-dir', run, '--input', input]);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output['added'], 1);
  assert.equal(output['merged'], 1);
  assert.equal(output['conflicts'], 0);

  const reviewArtifact = (await readJson(
    join(artifacts, 'review-obligations.json'),
  )) as Obj;
  const rows: Record<string, Obj> = {};
  for (const row of reviewArtifact['obligations']) {
    rows[row['obligation_id']] = row;
  }
  assert.equal(
    rows['COB-REQUIREMENT-b7cc16ac3dc8']['reviewer_obligation_id'],
    'COB-REQUIREMENT-REQ-AUTH-001',
  );
  const added = reviewArtifact['obligations'].find(
    (row: Obj) => row['reviewer_obligation_id'] === 'COB-INTERFACE-ERROR-BODY-ACCOUNT-LOCKED',
  );
  assert.ok(added, 'new reviewer obligation was not rewritten');
  assert.match(added['obligation_id'], /^COB-INTERFACE-[0-9a-f]{12}$/);
  assert.equal(reviewArtifact['merge_stats']['merged'], 1);
  assert.equal(reviewArtifact['merge_stats']['added'], 1);

  const ledger = (await readJson(
    join(artifacts, 'coverage-obligation-ir.json'),
  )) as Obj;
  const ids = new Set(ledger['obligations'].map((row: Obj) => row['obligation_id']));
  assert.equal(ids.size, ledger['obligations'].length);
  assert.ok(ids.has(added['obligation_id']));
});

test('re-merged review artifact preserves reviewer slugs and ledger hash', async (t) => {
  const temp = await tempDir(t);
  const run = join(temp.path, 'run');
  const artifacts = join(run, 'artifacts');
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-IDEMPOTENT',
      project_id: 'P',
      task_id: 'T',
      created_at: '2026-12-07T00:00:00Z',
    }),
    'utf8',
  );

  const requirementCount = 50;
  const interfaceCount = 42;
  const catalogObligations: Obj[] = [];
  for (let index = 0; index < requirementCount; index += 1) {
    const suffix = String(index).padStart(3, '0');
    catalogObligations.push(
      catalogRow({
        obligation_id: `COB-REQUIREMENT-cat-${suffix}`,
        family: 'requirement',
        dimension_id: 'REQ',
        coverage_item: 'requirement',
        target: { type: 'requirement', id: `REQ-${suffix}` },
      }),
    );
  }
  const ledgerPath = join(artifacts, 'coverage-obligation-ir.json');
  writeFileSync(
    ledgerPath,
    JSON.stringify({
      artifact_type: 'coverage_obligation_ir',
      artifact_id: 'COB-IR-RUN-IDEMPOTENT',
      obligations: catalogObligations,
      summary: {},
      gaps: [],
    }),
    'utf8',
  );

  const reviewObligations: Obj[] = [];
  const expectedReviewerIds: string[] = [];
  for (let index = 0; index < requirementCount; index += 1) {
    const suffix = String(index).padStart(3, '0');
    const slug = `COB-REQUIREMENT-REQ-${suffix}`;
    const row = reviewRow({
      obligation_id: slug,
      family: 'requirement',
      dimension_id: 'REQ',
      coverage_item: 'requirement',
      target: { requirement_id: `REQ-${suffix}` },
    });
    if (index === 0) row['reviewer_obligation_id'] = 'PRESERVED-REQ-000';
    reviewObligations.push(row);
    expectedReviewerIds.push(index === 0 ? 'PRESERVED-REQ-000' : slug);
  }
  for (let index = 0; index < interfaceCount; index += 1) {
    const suffix = String(index).padStart(3, '0');
    const slug = `COB-INTERFACE-NEW-${suffix}`;
    reviewObligations.push(
      reviewRow({
        obligation_id: slug,
        family: 'interface',
        dimension_id: 'NEW',
        coverage_item: 'new_obligation',
        target: { operation: `op-${suffix}`, status_code: 200 + index },
      }),
    );
    expectedReviewerIds.push(slug);
  }
  const total = reviewObligations.length;
  assert.equal(total, 92);
  const originalInput = join(temp.path, 'review-in.json');
  writeFileSync(originalInput, JSON.stringify({ obligations: reviewObligations }), 'utf8');

  const first = await runCli([
    'review-obligations',
    '--run-dir',
    run,
    '--input',
    originalInput,
  ]);
  assert.equal(first.status, 0, first.stderr);
  const firstOutput = JSON.parse(first.stdout.trim());
  assert.equal(firstOutput['added'], interfaceCount);
  assert.equal(firstOutput['merged'], requirementCount);

  const firstArtifact = (await readJson(
    join(artifacts, 'review-obligations.json'),
  )) as Obj;
  assert.equal(firstArtifact['obligations'].length, total);
  firstArtifact['obligations'].forEach((row: Obj, index: number) => {
    assert.equal(row['reviewer_obligation_id'], expectedReviewerIds[index]);
  });
  const firstLedger = (await readJson(ledgerPath)) as Obj;
  const firstHash = firstLedger['content_hash'];
  assert.ok(typeof firstHash === 'string' && firstHash);

  // 第二次消费第一次的输出产物：输入行已带 canonical ID + 原始 slug。
  const secondInput = join(temp.path, 'review-round2.json');
  writeFileSync(
    secondInput,
    readFileSync(join(artifacts, 'review-obligations.json')),
  );
  const second = await runCli([
    'review-obligations',
    '--run-dir',
    run,
    '--input',
    secondInput,
  ]);
  assert.equal(second.status, 0, second.stderr);
  const secondOutput = JSON.parse(second.stdout.trim());
  assert.equal(secondOutput['added'], 0);
  assert.equal(secondOutput['merged'], total);

  const secondArtifact = (await readJson(
    join(artifacts, 'review-obligations.json'),
  )) as Obj;
  assert.equal(secondArtifact['obligations'].length, total);
  secondArtifact['obligations'].forEach((row: Obj, index: number) => {
    assert.equal(row['reviewer_obligation_id'], expectedReviewerIds[index]);
  });
  const secondLedger = (await readJson(ledgerPath)) as Obj;
  assert.equal(secondLedger['content_hash'], firstHash);
});

test('canonical input id does not add a redundant reviewer_obligation_id', async (t) => {
  const temp = await tempDir(t);
  const run = join(temp.path, 'run');
  const artifacts = join(run, 'artifacts');
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(
    join(run, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-REDUNDANT',
      project_id: 'P',
      task_id: 'T',
      created_at: '2026-12-07T00:00:00Z',
    }),
    'utf8',
  );
  writeFileSync(
    join(artifacts, 'coverage-obligation-ir.json'),
    JSON.stringify({
      artifact_type: 'coverage_obligation_ir',
      artifact_id: 'COB-IR-RUN-REDUNDANT',
      obligations: [
        catalogRow({
          obligation_id: 'COB-REQUIREMENT-b7cc16ac3dc8',
          family: 'requirement',
          dimension_id: 'REQ',
          coverage_item: 'requirement',
          target: { type: 'requirement', id: 'REQ-AUTH-001' },
        }),
      ],
      summary: {},
      gaps: [],
    }),
    'utf8',
  );
  const input = join(temp.path, 'review-in.json');
  writeFileSync(
    input,
    JSON.stringify({
      obligations: [
        reviewRow({
          obligation_id: 'COB-REQUIREMENT-b7cc16ac3dc8',
          family: 'requirement',
          dimension_id: 'REQ',
          coverage_item: 'requirement',
          target: { requirement_id: 'REQ-AUTH-001' },
        }),
      ],
    }),
    'utf8',
  );
  const result = await runCli([
    'review-obligations',
    '--run-dir',
    run,
    '--input',
    input,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output['merged'], 1);
  const reviewArtifact = (await readJson(
    join(artifacts, 'review-obligations.json'),
  )) as Obj;
  const row = reviewArtifact['obligations'][0];
  assert.equal(row['obligation_id'], 'COB-REQUIREMENT-b7cc16ac3dc8');
  assert.equal('reviewer_obligation_id' in row, false);
});

test('exception merge keys distinguish free-text exception descriptions', () => {
  const key = (target: Obj) =>
    review_obligation_merge_key('exception', target, 'NULL', 'null');
  const businessRuleA = key({
    type: 'business_rule',
    id: 'BR-AUTH-006',
    condition: 0,
    exception: '审计写入失败时的处理未定义',
  });
  const businessRuleB = key({
    type: 'business_rule',
    id: 'BR-AUTH-006',
    condition: 0,
    exception: '审计日志字段、存储位置与保留期未定义',
  });
  const requirementA = key({
    type: 'requirement',
    id: 'REQ-AUTH-006',
    exception: '审计写入失败是否阻断锁定流程未定义',
  });
  const requirementB = key({
    type: 'requirement',
    id: 'REQ-AUTH-006',
    exception: '审计日志字段、存储位置、保留期与防篡改要求未定义',
  });
  assert.ok(businessRuleA);
  assert.ok(businessRuleB);
  assert.ok(requirementA);
  assert.ok(requirementB);
  assert.notEqual(businessRuleA, businessRuleB);
  assert.notEqual(requirementA, requirementB);
  // 同一主对象、同一 exception 文本（忽略空白差异）仍保持稳定相等。
  assert.equal(
    businessRuleA,
    key({
      type: 'business_rule',
      id: 'BR-AUTH-006',
      condition: 0,
      exception: '  审计写入失败时的处理未定义 ',
    }),
  );
});

test('reviewer added obligation with pending_info stays pending instead of uncovered', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-INTERFACE-OP-LOGIN-MISSING',
          family: 'interface',
          dimension_id: 'OP',
          coverage_item: 'operation',
          target: { type: 'interface', id: 'login' },
          pending_info: {
            missing_field: 'login.path',
            owner: '需求负责人',
            blocking: 'HIGH',
          },
        }),
      ],
    },
  );
  assert.equal(stats['added'], 1);
  const row = merged['obligations'][0];
  assert.equal(row['status'], 'pending');
  assert.deepEqual(row['pending_info'], {
    missing_field: 'login.path',
    owner: '需求负责人',
    blocking: 'HIGH',
  });
  assert.equal(String(row['question'] ?? '').includes('login.path'), true);
  assert.equal(row['disposition']['requested'], 'pending');
});

test('reviewer pending_info downgrades a covered HIGH risk obligation', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-STATE-3e787de8bcff',
        family: 'state',
        dimension_id: 'STATE',
        coverage_item: 'state',
        risk_level: 'HIGH',
        status: 'covered',
        target: { type: 'state', id: 'TM-AUTH-STATE-001', state: 'active' },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-STATE-TRANS-T-ST-05',
          family: 'state',
          dimension_id: 'STATE',
          coverage_item: 'state',
          risk_level: 'HIGH',
          target: { state: 'active' },
          pending_info: { missing_field: 'expiry_unlock_audit_scope' },
        }),
      ],
    },
  );
  assert.equal(stats['merged'], 1);
  const row = merged['obligations'][0];
  assert.equal(row['status'], 'pending');
  assert.deepEqual(row['pending_info'], { missing_field: 'expiry_unlock_audit_scope' });
  assert.equal(String(row['question'] ?? '').includes('expiry_unlock_audit_scope'), true);
});

test('reviewer pending_info is preserved without downgrading a covered LOW risk obligation', () => {
  const { merged } = mergeStats(
    ledgerWith([
      catalogRow({
        obligation_id: 'COB-STATE-low',
        family: 'state',
        dimension_id: 'STATE',
        coverage_item: 'state',
        risk_level: 'LOW',
        status: 'covered',
        target: { type: 'state', id: 'TM-AUTH-STATE-001', state: 'active' },
      }),
    ]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-STATE-TRANS-low',
          family: 'state',
          dimension_id: 'STATE',
          coverage_item: 'state',
          risk_level: 'LOW',
          target: { state: 'active' },
          pending_info: { missing_field: 'low_priority_note' },
        }),
      ],
    },
  );
  const row = merged['obligations'][0];
  assert.equal(row['status'], 'covered');
  assert.deepEqual(row['pending_info'], { missing_field: 'low_priority_note' });
});

test('re-merging pending_info reviewer obligations is idempotent', () => {
  const ledger = ledgerWith([
    catalogRow({
      obligation_id: 'COB-STATE-idem',
      family: 'state',
      dimension_id: 'STATE',
      coverage_item: 'state',
      risk_level: 'HIGH',
      status: 'covered',
      target: { type: 'state', id: 'TM-AUTH-STATE-001', state: 'active' },
    }),
  ]);
  const review = {
    obligations: [
      reviewRow({
        obligation_id: 'COB-STATE-TRANS-idem',
        family: 'state',
        dimension_id: 'STATE',
        coverage_item: 'state',
        risk_level: 'HIGH',
        target: { state: 'active' },
        pending_info: { missing_field: 'idempotent_note' },
      }),
    ],
  };
  const first = mergeReviewerObligations(ledger, review);
  const second = mergeReviewerObligations(first, review);
  assert.equal(second['obligations'].length, 1);
  assert.equal(second['obligations'][0]['status'], 'pending');
  assert.deepEqual(second['obligations'][0]['pending_info'], { missing_field: 'idempotent_note' });
});

test('scope exclusions mark reviewer obligations as N/A proposals', () => {
  const { merged, stats } = mergeStats(
    ledgerWith([]),
    {
      obligations: [
        reviewRow({
          obligation_id: 'COB-INTERFACE-OP-LOGIN-MISSING',
          family: 'interface',
          dimension_id: 'OP',
          coverage_item: 'operation',
          target: { type: 'interface', id: 'login' },
        }),
      ],
    },
    { scopeExclusions: [{ family: 'interface', reason: 'no Interface IR contract' }] },
  );
  assert.equal(stats['added'], 1);
  const row = merged['obligations'][0];
  assert.equal(row['status'], 'not_applicable_proposed');
  assert.equal(row['disposition']['requested'], 'not_applicable');
  assert.equal(
    String(row['disposition']['rationale']).includes('no Interface IR contract'),
    true,
  );
});
