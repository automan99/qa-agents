import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  build_ledger,
  collect_exclusions,
  covered_tuples,
  coverage_family_diagnostics,
  derive_obligations,
  extract_parameters,
  generate_tuples,
  load_catalog,
  merge_risk_obligations,
  typed_target_key,
} from '../coverage.js';
import { validateArtifact } from '../validate.js';
import { repoPath } from './helpers.js';

const CATALOG: any = load_catalog(repoPath('coverage', 'catalog.yaml'));
const SCHEMAS = repoPath('schemas');
const SOURCE = [{ document: 'PRD-1', version: 'v1', section: '1' }];
const HASH = 'sha256:' + 'a'.repeat(64);

function envelope(artifactId: string, artifactType: string): any {
  return {
    artifact_id: artifactId,
    artifact_type: artifactType,
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [{ document: 'PRD-1@v1#1' }],
    created_by: 'test',
    created_at: '2026-12-04T10:00:00Z',
    version: 1,
    content_hash: HASH,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
  };
}

function boundary_artifacts(version = 'v1'): any {
  const source = [{ document: 'PRD-1', version, section: '1' }];
  return {
    requirement_ir: {
      requirements: [{
        id: 'REQ-1', title: 'amount', description: 'd',
        type: 'functional', priority: 'P0',
        acceptance_criteria: ['ok'], source_refs: source,
        trust_level: 'explicit_requirement', confidence: 1.0,
        status: 'active',
        boundaries: [{
          id: 'BND-1', field: 'amount', value_type: 'decimal',
          min: 200, max: 1000,
          inclusive_min: true, inclusive_max: true,
        }],
      }],
    },
  };
}

function requirement_with_boundaries(boundaries: any[]): any {
  return {
    requirement_ir: {
      requirements: [{
        id: 'REQ-BND', title: 'name length', description: 'd',
        type: 'functional', priority: 'P0',
        acceptance_criteria: ['ok'], source_refs: SOURCE,
        trust_level: 'explicit_requirement', confidence: 1.0,
        status: 'active',
        boundaries,
      }],
    },
  };
}

function requirement_with_boundary(boundary: any): any {
  return requirement_with_boundaries([boundary]);
}

function exception_artifacts(exceptions: any[], status = 'active'): any {
  return {
    requirement_ir: {
      requirements: [{
        id: 'REQ-EXC', title: 'exceptions', description: 'd',
        type: 'functional', priority: 'P0',
        acceptance_criteria: ['ok'], source_refs: SOURCE,
        trust_level: 'explicit_requirement', confidence: 1.0,
        status,
        exceptions,
      }],
    },
  };
}

function rule_artifacts(
  ruleIds: string[] = ['BR-1', 'BR-2'],
  conditionRuleIds: string[] = ['BR-1'],
): any {
  const rules: any[] = [];
  for (const ruleId of ruleIds) {
    const rule: any = {
      id: ruleId,
      content: `rule ${ruleId}`,
      source_refs: SOURCE,
      confidence: 1.0,
      status: 'active',
    };
    if (conditionRuleIds.includes(ruleId)) rule['conditions'] = ['amount > 0'];
    rules.push(rule);
  }
  return { business_rule_ir: { rules } };
}

test('boundary items are complete', () => {
  const obligations = derive_obligations(boundary_artifacts(), CATALOG);
  const items = new Set(
    obligations
      .filter((o) => o['family'] === 'boundary' && o['dimension_id'] === 'BVA' && o['target']['id'] === 'REQ-1')
      .map((o) => o['coverage_item']),
  );
  assert.deepEqual(items, new Set([
    'min', 'min_inside', 'min_outside',
    'max', 'max_inside', 'max_outside',
  ]));
});

test('missing boundary value produces pending info', () => {
  const artifacts = boundary_artifacts();
  delete artifacts['requirement_ir']['requirements'][0]['boundaries'][0]['min'];
  const obligations = derive_obligations(artifacts, CATALOG);
  const pending = obligations.filter((o) => o['status'] === 'pending');
  assert.equal(pending.some((o) => o['family'] === 'boundary'), true);
  assert.equal(pending.every((o) => Boolean(o['question'])), true);
});

test('ids are stable across source version changes', () => {
  const v1Artifacts = boundary_artifacts('v1');
  const v2Artifacts = boundary_artifacts('v2');
  assert.notEqual(
    v1Artifacts['requirement_ir']['requirements'][0]['source_refs'][0]['version'],
    v2Artifacts['requirement_ir']['requirements'][0]['source_refs'][0]['version'],
  );
  const v1 = derive_obligations(v1Artifacts, CATALOG);
  const v2 = derive_obligations(v2Artifacts, CATALOG);
  assert.deepEqual(v1.map((o) => o['obligation_id']), v2.map((o) => o['obligation_id']));
});

test('deprecated requirement is excluded', () => {
  const artifacts = boundary_artifacts();
  artifacts['requirement_ir']['requirements'][0]['status'] = 'deprecated';
  const obligations = derive_obligations(artifacts, CATALOG);
  assert.equal(obligations.some((o) => o['target']['id'] === 'REQ-1'), false);
});

test('pending confirmation generates pending info', () => {
  const artifacts = boundary_artifacts();
  artifacts['requirement_ir']['requirements'][0]['status'] = 'pending_confirmation';
  const obligations = derive_obligations(artifacts, CATALOG);
  assert.equal(obligations.some((o) => o['status'] === 'pending'), true);
});

test('functional rule generates from conditions', () => {
  const obligations = derive_obligations(rule_artifacts(['BR-1']), CATALOG);
  const rules = obligations.filter((o) => o['family'] === 'functional' && o['dimension_id'] === 'RULE');
  assert.equal(rules.length, 1);
  assert.equal(rules[0]['coverage_item'], 'business_rule');
  assert.deepEqual(
    rules[0]['target'],
    { type: 'business_rule', id: 'BR-1', rule: 'BR-1' },
  );
  assert.equal(rules[0]['status'], 'uncovered');
  const matches = Object.fromEntries(
    rules[0]['required_evidence'].map((item: any) => [item['field'], item['match']]),
  );
  assert.deepEqual(matches, {
    condition_values: 'non_empty',
    expected_action: 'non_empty',
  });
});

test('functional rule missing conditions is pending', () => {
  const obligations = derive_obligations(rule_artifacts(['BR-1', 'BR-2'], ['BR-1']), CATALOG);
  const byRule: Record<string, any> = {};
  for (const o of obligations) {
    if (o['family'] === 'functional' && o['dimension_id'] === 'RULE') byRule[o['target']['id']] = o;
  }
  assert.deepEqual(new Set(Object.keys(byRule)), new Set(['BR-1', 'BR-2']));
  assert.equal(byRule['BR-2']['status'], 'pending');
  assert.equal(Boolean(byRule['BR-2']['question']), true);
});

test('length boundary items are derived', () => {
  const artifacts = requirement_with_boundary({
    id: 'BND-LEN', field: 'name', value_type: 'string',
    min_length: 1, max_length: 10,
  });
  const obligations = derive_obligations(artifacts, CATALOG)
    .filter((o) => o['family'] === 'boundary' && o['dimension_id'] === 'LENGTH');
  const byItem: Record<string, any> = Object.fromEntries(obligations.map((o) => [o['coverage_item'], o]));
  assert.deepEqual(
    new Set(Object.keys(byItem)),
    new Set(['min_length', 'max_length', 'max_length_plus_one']),
  );
  assert.deepEqual(byItem['min_length']['expected_values'], { boundary_field: 'name', boundary_value: 1 });
  assert.deepEqual(byItem['max_length']['expected_values'], { boundary_field: 'name', boundary_value: 10 });
  assert.deepEqual(byItem['max_length_plus_one']['expected_values'], { boundary_field: 'name', boundary_value: 11 });
});

test('length boundary missing max is pending', () => {
  const artifacts = requirement_with_boundary({
    id: 'BND-LEN', field: 'name', value_type: 'string',
    min_length: 1,
  });
  const byItem: Record<string, any> = {};
  for (const o of derive_obligations(artifacts, CATALOG)) {
    if (o['family'] === 'boundary' && o['dimension_id'] === 'LENGTH') byItem[o['coverage_item']] = o;
  }
  assert.equal(byItem['min_length']['status'], 'uncovered');
  for (const item of ['max_length', 'max_length_plus_one']) {
    assert.equal(byItem[item]['status'], 'pending');
    assert.equal(Boolean(byItem[item]['question']), true);
  }
});

test('decimal precision is derived', () => {
  const artifacts = requirement_with_boundary({
    id: 'BND-DEC', field: 'price', value_type: 'decimal',
    precision: 2,
  });
  const decimal = derive_obligations(artifacts, CATALOG)
    .filter((o) => o['family'] === 'boundary' && o['dimension_id'] === 'DECIMAL');
  assert.equal(decimal.length, 1);
  assert.equal(decimal[0]['coverage_item'], 'precision');
  assert.deepEqual(decimal[0]['expected_values'], { boundary_field: 'price', boundary_value: 2 });
});

test('decimal missing precision is pending', () => {
  const artifacts = requirement_with_boundary({
    id: 'BND-DEC', field: 'price', value_type: 'decimal',
  });
  const decimal = derive_obligations(artifacts, CATALOG)
    .filter((o) => o['family'] === 'boundary' && o['dimension_id'] === 'DECIMAL');
  assert.equal(decimal.length, 1);
  assert.equal(decimal[0]['status'], 'pending');
  assert.equal(Boolean(decimal[0]['question']), true);
});

test('mixed boundaries do not cross dimensions', () => {
  const artifacts = requirement_with_boundaries([
    { id: 'BND-DEC', field: 'price', value_type: 'decimal', precision: 2 },
    { id: 'BND-LEN', field: 'name', value_type: 'string', min_length: 1, max_length: 10 },
  ]);
  const obligations = derive_obligations(artifacts, CATALOG);
  const lengthFields = new Set(
    obligations
      .filter((o) => o['family'] === 'boundary' && o['dimension_id'] === 'LENGTH')
      .map((o) => o['target']['field']),
  );
  const decimalFields = new Set(
    obligations
      .filter((o) => o['family'] === 'boundary' && o['dimension_id'] === 'DECIMAL')
      .map((o) => o['target']['field']),
  );
  assert.deepEqual(lengthFields, new Set(['name']));
  assert.deepEqual(decimalFields, new Set(['price']));
  for (const obligation of obligations) {
    if (
      obligation['family'] === 'boundary' &&
      ['LENGTH', 'DECIMAL'].includes(obligation['dimension_id'])
    ) {
      assert.equal(obligation['status'], 'uncovered');
    }
  }
});

test('fractional boundary step stays in range', () => {
  const artifacts = requirement_with_boundary({
    id: 'BND-F', field: 'rate', value_type: 'decimal',
    min: 0.5, max: 1.0,
    inclusive_min: true, inclusive_max: true,
  });
  const byItem: Record<string, any> = {};
  for (const o of derive_obligations(artifacts, CATALOG)) {
    if (o['family'] === 'boundary' && o['dimension_id'] === 'BVA') byItem[o['coverage_item']] = o;
  }
  assert.equal(byItem['min']['expected_values']['boundary_value'], 0.5);
  assert.equal(byItem['max']['expected_values']['boundary_value'], 1.0);
  for (const item of ['min_inside', 'max_inside']) {
    const value = byItem[item]['expected_values']['boundary_value'];
    assert.ok(value >= 0.5);
    assert.ok(value <= 1.0);
  }
  for (const item of ['min_outside', 'max_outside']) {
    assert.equal(byItem[item]['status'], 'uncovered');
  }
});

test('degenerate boundary derived values are pending', () => {
  const artifacts = requirement_with_boundary({
    id: 'BND-D', field: 'amount', value_type: 'integer',
    min: 5, max: 5,
    inclusive_min: true, inclusive_max: true,
  });
  const byItem: Record<string, any> = {};
  for (const o of derive_obligations(artifacts, CATALOG)) {
    if (o['family'] === 'boundary' && o['dimension_id'] === 'BVA') byItem[o['coverage_item']] = o;
  }
  assert.equal(byItem['min']['expected_values']['boundary_value'], 5);
  assert.equal(byItem['max']['expected_values']['boundary_value'], 5);
  for (const item of ['min_inside', 'min_outside', 'max_inside', 'max_outside']) {
    assert.equal(byItem[item]['status'], 'pending');
    assert.equal(Boolean(byItem[item]['question']), true);
    assert.equal('boundary_value' in (byItem[item]['expected_values'] ?? {}), false);
  }
});

test('zero boundary value is kept with equals', () => {
  const artifacts = requirement_with_boundary({
    id: 'BND-Z', field: 'amount', value_type: 'integer',
    min: 0, max: 100,
    inclusive_min: true, inclusive_max: true,
  });
  const minObligation = derive_obligations(artifacts, CATALOG)
    .find((o) => o['family'] === 'boundary' && o['dimension_id'] === 'BVA' && o['coverage_item'] === 'min');
  assert.ok(minObligation);
  assert.deepEqual(minObligation['expected_values'], { boundary_field: 'amount', boundary_value: 0 });
  const matches = Object.fromEntries(
    minObligation['required_evidence'].map((item: any) => [item['field'], item['match']]),
  );
  assert.equal(matches['boundary_value'], 'equals');
});

test('camelcase length aliases are detected', () => {
  const artifacts = requirement_with_boundary({
    id: 'BND-CAMEL', field: 'name', value_type: 'string',
    minLength: 2, maxLength: 8,
  });
  const obligations = derive_obligations(artifacts, CATALOG);
  const length: Record<string, any> = {};
  for (const o of obligations) {
    if (o['family'] === 'boundary' && o['dimension_id'] === 'LENGTH') length[o['coverage_item']] = o;
  }
  assert.deepEqual(new Set(Object.keys(length)), new Set(['min_length', 'max_length', 'max_length_plus_one']));
  assert.equal(length['min_length']['expected_values']['boundary_value'], 2);
  assert.equal(length['max_length']['expected_values']['boundary_value'], 8);
  assert.equal(length['max_length_plus_one']['expected_values']['boundary_value'], 9);
  const bva = new Set(
    obligations
      .filter((o) => o['family'] === 'boundary' && o['dimension_id'] === 'BVA')
      .map((o) => o['coverage_item']),
  );
  assert.deepEqual(bva, new Set([
    'min', 'min_inside', 'min_outside',
    'max', 'max_inside', 'max_outside',
  ]));
});

test('timeout exception is pending', () => {
  const obligations = derive_obligations(exception_artifacts(['request timeout']), CATALOG);
  const timeout = obligations.filter((o) => o['family'] === 'exception' && o['dimension_id'] === 'TIMEOUT');
  assert.equal(timeout.length, 1);
  assert.equal(timeout[0]['status'], 'pending');
  assert.equal(Boolean(timeout[0]['question']), true);
});

test('unclassifiable exception is null pending', () => {
  const obligations = derive_obligations(exception_artifacts(['unexpected behavior']), CATALOG);
  const nullItems = obligations.filter((o) => o['family'] === 'exception' && o['dimension_id'] === 'NULL');
  assert.equal(nullItems.length, 1);
  assert.equal(nullItems[0]['status'], 'pending');
  assert.equal(Boolean(nullItems[0]['question']), true);
});

test('ambiguity statements in exceptions do not become null exception obligations', () => {
  const obligations = derive_obligations(
    exception_artifacts([
      '第 5 次错误的当次响应形态未定义',
      '第 5 次密码错误的当次响应是否已经携带 ACCOUNT_LOCKED 未在文档定义',
      'duplicate request retry',
    ]),
    CATALOG,
  );
  const nullItems = obligations.filter((o) => o['family'] === 'exception' && o['dimension_id'] === 'NULL');
  assert.equal(nullItems.length, 0);
  const concurrency = obligations.filter((o) => o['family'] === 'exception' && o['dimension_id'] === 'CONCURRENCY');
  assert.equal(concurrency.length, 0);
  const retry = obligations.filter((o) => o['family'] === 'exception' && o['dimension_id'] === 'RETRY');
  assert.equal(retry.length, 1);
  assert.equal(retry[0]['status'], 'pending');
});

test('classifiable non threshold exception is uncovered', () => {
  const obligations = derive_obligations(exception_artifacts(['malformed payload']), CATALOG);
  const formatObligations = obligations.filter((o) => o['family'] === 'exception' && o['dimension_id'] === 'FORMAT');
  assert.equal(formatObligations.length, 1);
  assert.equal(formatObligations[0]['status'], 'uncovered');
});

test('business rule exception target key', () => {
  const artifacts = {
    business_rule_ir: {
      rules: [{
        id: 'BR-EXC', content: 'network rule',
        source_refs: SOURCE, confidence: 1.0,
        status: 'active',
        exceptions: ['network offline'],
      }],
    },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const network = obligations.filter((o) => o['family'] === 'exception' && o['dimension_id'] === 'NETWORK');
  assert.equal(network.length, 1);
  assert.deepEqual(network[0]['target'], {
    type: 'business_rule', id: 'BR-EXC',
    condition: 0, exception: 'network offline',
  });
  assert.equal(
    typed_target_key(network[0]['target']),
    'business_rule:BR-EXC|condition=0|exception=network offline',
  );
  assert.equal(network[0]['status'], 'uncovered');
});

test('deprecated rule exception is excluded', () => {
  const artifacts = {
    business_rule_ir: {
      rules: [{
        id: 'BR-EXC', content: 'network rule',
        source_refs: SOURCE, confidence: 1.0,
        status: 'deprecated',
        exceptions: ['network offline'],
      }],
    },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  assert.equal(obligations.some((o) => o['target']['id'] === 'BR-EXC'), false);
});

test('empty string exception is pending not dropped', () => {
  const obligations = derive_obligations(exception_artifacts(['']), CATALOG);
  const nullItems = obligations.filter((o) => o['family'] === 'exception' && o['dimension_id'] === 'NULL');
  assert.equal(nullItems.length, 1);
  assert.equal(nullItems[0]['status'], 'pending');
  assert.equal(Boolean(nullItems[0]['question']), true);
});

function state_artifacts(): any {
  return {
    test_model_ir: { models: [{
      id: 'TM-STATE', type: 'state_transition',
      description: 'order lifecycle',
      states: ['CREATED', 'PAID', 'CANCELLED'],
      transitions: [
        { id: 'TR-1', from_state: 'CREATED', event: 'PAY', to_state: 'PAID', side_effects: [] },
        { id: 'TR-2', from_state: 'PAID', event: 'CANCEL', to_state: 'CANCELLED', side_effects: ['refund'] },
      ],
    }] },
    requirement_ir: { requirements: [{
      id: 'REQ-STATE', title: 'order', description: 'd',
      type: 'functional', priority: 'P1',
      acceptance_criteria: ['ok'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'active', states: ['CREATED', 'PAID', 'CANCELLED'],
    }] },
  };
}

test('all states transitions and invalid transitions', () => {
  const obligations = derive_obligations(state_artifacts(), CATALOG);
  const items = new Set(
    obligations.filter((o) => o['family'] === 'state').map((o) => o['coverage_item']),
  );
  for (const item of ['state', 'transition_valid', 'transition_invalid']) {
    assert.equal(items.has(item), true);
  }
  const invalid = obligations.filter((o) => o['family'] === 'state' && o['coverage_item'] === 'transition_invalid');
  assert.ok(invalid.length >= 3); // 每个状态 × 每个事件
});

test('state invalid transition has null target', () => {
  const obligations = derive_obligations(state_artifacts(), CATALOG);
  const invalid = obligations.filter((o) => o['family'] === 'state' && o['coverage_item'] === 'transition_invalid');
  assert.ok(invalid.length > 0);
  for (const obligation of invalid) {
    assert.equal('to_state' in obligation['expected_values'], true);
    assert.equal(obligation['expected_values']['to_state'], null);
    assert.equal(obligation['status'], 'uncovered');
  }
});

test('state with states but no transitions is pending', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-ONLY-STATES', type: 'state_transition',
      description: 'partial', states: ['A', 'B'],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  for (const item of [
    'transition_valid', 'transition_invalid', 'transition_pair',
    'guard', 'side_effect', 'terminal', 'round_trip',
  ]) {
    const matched = obligations.filter((o) => o['family'] === 'state' && o['coverage_item'] === item);
    assert.equal(matched.length, 1, item);
    assert.equal(matched[0]['status'], 'pending');
    assert.equal(Boolean(matched[0]['question']), true);
  }
  const states = obligations.filter((o) => o['family'] === 'state' && o['coverage_item'] === 'state');
  assert.equal(states.length, 2);
});

test('permission matrix includes other owner', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-PERM', type: 'role_permission',
      description: 'cancel order',
      roles: ['CLERK', 'CUSTOMER'],
      permissions: [{
        role: 'CLERK', action: 'cancelOrder',
        resource: 'order', ownership: 'other',
        effect: 'deny',
      }],
    }] },
    requirement_ir: { requirements: [{
      id: 'REQ-PERM', title: 'cancel', description: 'd',
      type: 'functional', priority: 'P0',
      acceptance_criteria: ['ok'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'active', roles: ['CLERK', 'CUSTOMER'],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const perm = obligations.filter((o) => o['family'] === 'permission');
  assert.equal(perm.some((o) => o['coverage_item'] === 'deny_other'), true);
});

test('permission role without declaration defaults to deny', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-PERM-DENY', type: 'role_permission',
      description: 'no declarations', roles: ['CLERK'],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const denies = obligations.filter((o) => o['family'] === 'permission' && o['coverage_item'] === 'deny');
  assert.equal(denies.length, 1);
  assert.equal(denies[0]['expected_values']['expected_result'], 'deny');
  assert.equal(denies[0]['expected_values']['role'], 'CLERK');
});

test('decision table rules are one obligation each', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-DEC', type: 'decision_table',
      description: 'discount',
      conditions: [{ name: 'vip', values: [true, false] }],
      rules: [
        { id: 'R-1', when: { vip: true }, actions: ['discount'] },
        { id: 'R-2', when: { vip: false }, actions: ['no_discount'] },
      ],
    }] },
    requirement_ir: { requirements: [{
      id: 'REQ-DEC', title: 'discount', description: 'd',
      type: 'functional', priority: 'P2',
      acceptance_criteria: ['ok'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'active',
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const rules = new Set(
    obligations
      .filter((o) => o['family'] === 'decision' && o['coverage_item'] === 'rule')
      .map((o) => o['target']['rule']),
  );
  assert.deepEqual(rules, new Set(['R-1', 'R-2']));
});

test('decision impossible and conflict are derived', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-DEC-C', type: 'decision_table',
      description: 'gap',
      conditions: [{ name: 'vip', values: [true, false] }],
      rules: [
        { id: 'R-1', when: { vip: true }, actions: ['a'] },
        { id: 'R-2', when: { vip: true }, actions: ['b'] },
      ],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const impossible = obligations.filter((o) => o['family'] === 'decision' && o['coverage_item'] === 'impossible');
  const conflicts = obligations.filter((o) => o['family'] === 'decision' && o['coverage_item'] === 'conflict');
  assert.equal(impossible.length, 1);
  assert.deepEqual(impossible[0]['expected_values']['condition_values'], { vip: false });
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0]['expected_values']['condition_values'], { vip: true });
});

test('decision table accepts object actions and domain conditions', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-DEC-OBJ', type: 'decision_table',
      description: 'login',
      conditions: [{ id: 'C1', name: 'locked', domain: ['true', 'false'] }],
      decisions: [
        {
          id: 'R-1', when: { locked: 'true' },
          actions: [{ type: 'reject', http_status: 429 }, { type: 'no_session' }],
        },
        { id: 'R-2', when: { locked: 'false' }, actions: [{ type: 'auth_success' }] },
      ],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const rules = obligations.filter((o) => o['family'] === 'decision' && o['coverage_item'] === 'rule');
  assert.equal(rules.length, 2);
  assert.equal(rules.every((o) => o['status'] !== 'pending'), true);
  assert.deepEqual(
    new Set(rules.map((o) => o['expected_values']['expected_action']).flat()),
    new Set(['reject', 'no_session', 'auth_success']),
  );
  const actions = obligations.filter((o) => o['family'] === 'decision' && o['coverage_item'] === 'action');
  assert.deepEqual(
    new Set(actions.map((o) => o['expected_values']['action'])),
    new Set(['reject', 'no_session', 'auth_success']),
  );
  const impossible = obligations.filter((o) => o['family'] === 'decision' && o['coverage_item'] === 'impossible');
  assert.equal(impossible.some((o) => o['status'] === 'pending'), false);
});

test('decision rules with refinement keys cover their base combinations', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-DEC-REFINE', type: 'decision_table',
      description: 'refined rules',
      conditions: [
        { name: 'a', values: [true, false] },
        { name: 'b', values: [true, false] },
      ],
      decisions: [
        { id: 'R-1', when: { a: true, b: true, failure_after: '<5' }, actions: ['x'] },
        { id: 'R-2', when: { a: true, b: false, failure_after: '<5' }, actions: ['y'] },
        { id: 'R-3', when: { a: false, b: '*' }, actions: ['z'] },
      ],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const impossible = obligations.filter((o) => o['family'] === 'decision' && o['coverage_item'] === 'impossible');
  assert.equal(impossible.length, 0);
});

test('placeholder undefined actions are not coverage actions', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-DEC-UNDEF', type: 'decision_table',
      description: 'placeholder action',
      conditions: [{ name: 'a', values: [true, false] }],
      decisions: [
        { id: 'R-1', when: { a: true }, actions: [{ type: 'reject' }] },
        { id: 'R-2', when: { a: false }, actions: [{ type: 'undefined' }] },
      ],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const actions = obligations.filter((o) => o['family'] === 'decision' && o['coverage_item'] === 'action');
  assert.deepEqual(new Set(actions.map((o) => o['expected_values']['action'])), new Set(['reject']));
  const rules = obligations.filter((o) => o['family'] === 'decision' && o['coverage_item'] === 'rule');
  const r2 = rules.find((o) => o['target']['rule'] === 'R-2');
  assert.equal(r2?.['expected_values']?.['expected_action'], undefined);
});

test('decision wildcard rules cover combinations', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-DEC-WILD', type: 'decision_table',
      description: 'wildcards',
      conditions: [
        { id: 'C1', name: 'a', domain: [true, false] },
        { id: 'C2', name: 'b', domain: [true, false] },
      ],
      decisions: [
        { id: 'R-1', when: { C1: '*', C2: true }, actions: ['x'] },
        { id: 'R-2', when: { C1: '*', C2: false }, actions: ['y'] },
      ],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const impossible = obligations.filter((o) => o['family'] === 'decision' && o['coverage_item'] === 'impossible');
  assert.equal(impossible.length, 0);
});

test('decision model constraints exclude unreachable combinations', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-DEC-CONSTRAINT', type: 'decision_table',
      description: 'time only matters when locked',
      conditions: [
        { id: 'C1', name: 'lock_state', values: ['active', 'locked'] },
        { id: 'C2', name: 'time_vs_expiry', values: ['before', 'after', 'not_applicable'] },
      ],
      constraints: [
        { when: { lock_state: 'active', time_vs_expiry: 'before' } },
        { when: { lock_state: 'active', time_vs_expiry: 'after' } },
      ],
      decisions: [
        { id: 'R-1', when: { lock_state: 'active', time_vs_expiry: 'not_applicable' }, actions: ['x'] },
        { id: 'R-2', when: { lock_state: 'locked', time_vs_expiry: 'before' }, actions: ['y'] },
        { id: 'R-3', when: { lock_state: 'locked', time_vs_expiry: 'after' }, actions: ['z'] },
        { id: 'R-4', when: { lock_state: 'locked', time_vs_expiry: 'not_applicable' }, actions: ['w'] },
      ],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const impossible = obligations.filter((o) => o['family'] === 'decision' && o['coverage_item'] === 'impossible');
  assert.equal(impossible.length, 0);
});

function interface_artifacts(): any {
  return {
    interface_ir: {
      interfaces: [{
        id: 'IF-1',
        operation_id: 'IF-ORDER-API.createOrder',
        method: 'POST',
        path: '/orders',
        parameters: [
          {
            name: 'amount', in: 'body', required: true,
            schema: { type: 'number', minimum: 0.01, maximum: 100000 },
          },
        ],
        responses: ['200', '400', '500'],
        response_details: {
          '200': { description: 'ok' },
          '400': { description: 'bad request' },
          '500': { description: 'server error' },
        },
        source_refs: SOURCE,
      }],
    },
    requirement_ir: { requirements: [{
      id: 'REQ-IF', title: 'create order', description: 'd',
      type: 'functional', priority: 'P0',
      acceptance_criteria: ['ok'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'active',
      interfaces: [{
        operation_id: 'IF-ORDER-API.createOrder',
        method: 'POST', path: '/orders',
      }],
    }] },
  };
}

test('interface operation and status codes', () => {
  const obligations = derive_obligations(interface_artifacts(), CATALOG);
  const items = new Set(
    obligations.filter((o) => o['family'] === 'interface').map((o) => o['coverage_item']),
  );
  for (const item of ['operation', 'parameter_required', 'status_2xx', 'status_4xx', 'status_5xx']) {
    assert.equal(items.has(item), true);
  }
});

test('family diagnostic fires when a security signal has zero obligations', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-ROLE-SEC', type: 'role_permission',
      description: 'roles',
      roles: ['user', 'admin'],
      permissions: [
        { role: 'user', action: 'login', resource: 'login', decision: 'allow' },
        { role: 'admin', action: 'unlock', resource: 'account', decision: 'allow' },
      ],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const diagnostics = coverage_family_diagnostics(artifacts, CATALOG, obligations);
  assert.equal(diagnostics.some((d) => d['family'] === 'security'), true);
});

test('scope exclusions suppress family zero diagnostics', () => {
  const artifacts: any = {
    test_model_ir: { models: [{
      id: 'TM-ROLE-SEC', type: 'role_permission',
      description: 'roles',
      roles: ['user', 'admin'],
      permissions: [],
    }] },
    strategy_ir: {
      coverage_exclusions: [{ family: 'security', reason: 'out of scope' }],
    },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const diagnostics = coverage_family_diagnostics(artifacts, CATALOG, obligations);
  assert.equal(diagnostics.some((d) => d['family'] === 'security'), false);
});

test('family diagnostic fires when a data timestamp field has zero time obligations', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-TIME-DATA', type: 'data_relation',
      description: 'lock state',
      entities: [{
        name: 'lock_state',
        fields: [{ name: 'lock_expires_at', type: 'timestamp' }],
      }],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const diagnostics = coverage_family_diagnostics(artifacts, CATALOG, obligations);
  assert.equal(diagnostics.some((d) => d['family'] === 'time'), true);
});

test('strategy coverage_exclusions turn obligations into N/A proposals', () => {
  const artifacts = interface_artifacts();
  artifacts['strategy_ir'] = {
    coverage_exclusions: [{ family: 'interface', reason: 'no Interface IR contract' }],
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const iface = obligations.filter((o) => o['family'] === 'interface');
  assert.ok(iface.length > 0);
  assert.equal(iface.every((o) => o['status'] === 'not_applicable_proposed'), true);
  assert.equal(iface[0]['disposition']['requested'], 'not_applicable');
  assert.equal(
    String(iface[0]['disposition']['rationale']).includes('no Interface IR contract'),
    true,
  );
});

test('interface missing response produces pending', () => {
  const artifacts = interface_artifacts();
  const responses = artifacts['interface_ir']['interfaces'][0]['responses'];
  responses.splice(responses.indexOf('400'), 1);
  delete artifacts['interface_ir']['interfaces'][0]['response_details']['400'];
  const obligations = derive_obligations(artifacts, CATALOG);
  const missing4xx = obligations.filter((o) => o['family'] === 'interface' && o['dimension_id'] === 'STATUS-4XX');
  assert.ok(missing4xx.length > 0);
  assert.deepEqual(new Set(missing4xx.map((o) => o['coverage_item'])), new Set(['status_4xx']));
  assert.equal(missing4xx.every((o) => o['status'] === 'pending'), true);
  assert.equal(missing4xx.every((o) => Boolean(o['question'])), true);
});

test('data crud and constraints', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-DATA', type: 'data_relation',
      description: 'order entity',
      entities: [{
        name: 'order',
        fields: ['id', 'amount'],
        constraints: [
          { type: 'unique', field: 'order_no' },
          { type: 'required', field: 'amount' },
        ],
      }],
    }] },
    requirement_ir: { requirements: [{
      id: 'REQ-DATA', title: 'order data', description: 'd',
      type: 'functional', priority: 'P1',
      acceptance_criteria: ['ok'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'active',
      data_constraints: [{
        id: 'DC-1', entity: 'order', field: 'order_no',
        constraint: 'unique',
      }],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const items = new Set(
    obligations.filter((o) => o['family'] === 'data').map((o) => o['coverage_item']),
  );
  for (const item of ['create', 'read', 'update', 'delete', 'unique', 'required']) {
    assert.equal(items.has(item), true);
  }
});

test('collection boundary is not empty for data entity', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-COLL', type: 'data_relation',
      entities: [{
        name: 'order', fields: ['id', 'amount'],
        max_items: 5,
      }],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG, { tier_override: 'CRITICAL' });
  const collection: Record<string, any> = {};
  for (const o of obligations) {
    if (o['family'] === 'boundary' && o['dimension_id'] === 'COLLECTION') collection[o['coverage_item']] = o;
  }
  assert.deepEqual(new Set(Object.keys(collection)), new Set(['empty', 'single', 'max', 'max_plus_one']));
  assert.equal(collection['max']['expected_values']['boundary_value'], 5);
  assert.equal(collection['max_plus_one']['expected_values']['boundary_value'], 6);
});

test('legacy kind/parameter boundaries do not create field-less pending noise', () => {
  const artifacts = requirement_with_boundaries([
    {
      id: 'BND-1', kind: 'threshold',
      parameter: 'consecutive_failures', value: 5, unit: '次',
      relation: '达到阈值即触发锁定',
    },
  ]);
  artifacts['test_model_ir'] = {
    models: [{
      id: 'TM-DATA-LEGACY', type: 'data_relation',
      description: 'lock state',
      entities: [{
        name: 'lock_state',
        fields: [{ name: 'consecutive_failures', type: 'integer', min: 0, max: 5 }],
      }],
    }],
  };
  const obligations = derive_obligations(artifacts, CATALOG, { tier_override: 'CRITICAL' });
  const fieldlessPending = obligations.filter(
    (o) => o['family'] === 'boundary' &&
      o['status'] === 'pending' &&
      /缺少 field/.test(String(o['question'] ?? '')),
  );
  assert.equal(fieldlessPending.length, 0);
  const dataBva = obligations.filter(
    (o) => o['family'] === 'boundary' &&
      o['dimension_id'] === 'BVA' &&
      o['target']['type'] === 'data_entity',
  );
  assert.equal(new Set(dataBva.map((o) => o['coverage_item'])).size, 6);
});

test('data entity field min/max generates boundary values', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-DATA-BVA', type: 'data_relation',
      description: 'lock state',
      entities: [{
        name: 'lock_state',
        fields: [{ name: 'consecutive_failures', type: 'integer', min: 0, max: 5 }],
      }],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG, { tier_override: 'CRITICAL' });
  const bva: Record<string, any> = {};
  for (const o of obligations) {
    if (o['family'] === 'boundary' && o['dimension_id'] === 'BVA') bva[o['coverage_item']] = o;
  }
  assert.deepEqual(
    new Set(Object.keys(bva)),
    new Set(['min', 'min_inside', 'min_outside', 'max', 'max_inside', 'max_outside']),
  );
  assert.equal(bva['min']['expected_values']['boundary_value'], 0);
  assert.equal(bva['min_inside']['expected_values']['boundary_value'], 1);
  assert.equal(bva['max']['expected_values']['boundary_value'], 5);
  assert.equal(bva['max_inside']['expected_values']['boundary_value'], 4);
  assert.equal(bva['max_outside']['expected_values']['boundary_value'], 6);
});

test('model-level data constraints are attached and typed invariants are derived', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-DATA-MODEL-CONSTRAINT', type: 'data_relation',
      description: 'lock state',
      entities: [{
        name: 'lock_state',
        fields: [{ name: 'consecutive_failures', type: 'integer', min: 0, max: 5 }],
      }],
      constraints: [
        { id: 'DC-1', field: 'consecutive_failures', rule: '值域 0..5' },
      ],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const data = obligations.filter((o) => o['family'] === 'data');
  assert.equal(
    data.some((o) => o['status'] === 'pending' && String(o['question'] ?? '').includes('缺少字段约束声明')),
    false,
  );
  assert.equal(data.some((o) => o['coverage_item'] === 'consistency'), true);
});

test('performance without threshold is pending', () => {
  const artifacts = {
    requirement_ir: { requirements: [{
      id: 'REQ-PERF', title: 'fast', description: 'respond quickly',
      type: 'nonfunctional', priority: 'P1',
      acceptance_criteria: ['fast'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'active',
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const perf = obligations.filter((o) => o['family'] === 'quality');
  assert.equal(perf.some((o) => o['status'] === 'pending'), true);
});

test('timezone missing is pending', () => {
  const artifacts = {
    requirement_ir: { requirements: [{
      id: 'REQ-TIME', title: 'expiry', description: 'expires',
      type: 'functional', priority: 'P1',
      acceptance_criteria: ['expires'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'active',
      temporal_fields: [{
        field: 'expire_at', format: 'ISO-8601',
        timezone: 'unknown',
      }],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  assert.equal(
    obligations.some((o) => o['family'] === 'time' && o['status'] === 'pending'),
    true,
  );
});

test('parameter model generates pairwise tuples', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-PARAMS', type: 'parameter_model',
      description: 'checkout',
      parameters: [
        { name: 'channel', levels: ['web', 'app', 'api'] },
        { name: 'currency', levels: ['CNY', 'USD'] },
        { name: 'vip', levels: [true, false] },
      ],
      constraints: [],
      strength: 2,
    }] },
    requirement_ir: { requirements: [{
      id: 'REQ-PARAM', title: 'checkout', description: 'd',
      type: 'functional', priority: 'P1',
      acceptance_criteria: ['ok'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'active',
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const tupleObligations = obligations.filter(
    (o) => o['family'] === 'data' && o['coverage_item'].startsWith('tuple:'),
  );
  assert.ok(tupleObligations.length > 0);
});

test('extract parameters merges interface levels', () => {
  const parameters = extract_parameters({
    interface_ir: { interfaces: [{
      id: 'IF-P', parameters: [
        { name: 'channel', schema: { enum: ['web', 'app'] } },
        { name: 'currency', enum: ['CNY', 'USD'] },
        { name: 'vip', required: false },
      ],
    }] },
  });
  assert.deepEqual(
    new Set(parameters['factors'].map((factor: any) => factor['name'])),
    new Set(['channel', 'currency']),
  );
});

test('covered tuples requires all levels', () => {
  const parameters = { factors: [
    { name: 'a', levels: [1, 2] },
    { name: 'b', levels: ['x', 'y'] },
  ], strength: 2 };
  const tuples = generate_tuples(parameters);
  const covered = covered_tuples(
    [{ test_data: { a: 2, b: 'y' } }, { test_data: { a: 1 } }],
    tuples,
  );
  const expected = new Set(
    tuples
      .filter((item: any) => JSON.stringify(item['values']) === JSON.stringify({ a: 2, b: 'y' }))
      .map((item: any) => item['index']),
  );
  assert.deepEqual(covered, expected);
});

test('data mutation pending confirmation is pending', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-DATA-PENDING', type: 'data_relation',
      description: 'pending', status: 'pending_confirmation',
      entities: [{
        name: 'order', fields: ['id'],
        operations: [{ name: 'createOrder', method: 'POST' }],
      }],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const idempotency = obligations.filter((o) => o['family'] === 'data' && o['dimension_id'] === 'IDEMPOTENCY');
  assert.ok(idempotency.length > 0);
  for (const obligation of idempotency) {
    assert.equal(obligation['status'], 'pending');
    assert.equal(Boolean(obligation['question']), true);
  }
});

test('data lifecycle signal pending confirmation is pending', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-RET-PENDING', type: 'data_relation',
      description: 'pending', status: 'pending_confirmation',
      entities: [{
        name: 'order', fields: ['id'], retention_days: 30,
      }],
    }] },
  };
  const retention = derive_obligations(artifacts, CATALOG)
    .filter((o) => o['family'] === 'data' && o['dimension_id'] === 'RETENTION');
  assert.ok(retention.length > 0);
  for (const obligation of retention) {
    assert.equal(obligation['status'], 'pending');
    assert.equal(Boolean(obligation['question']), true);
  }
});

test('quality pending confirmation is pending', () => {
  const artifacts = {
    requirement_ir: { requirements: [{
      id: 'REQ-Q-PENDING', title: 'perf', description: 'd',
      type: 'nonfunctional', priority: 'P1',
      acceptance_criteria: ['fast'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'pending_confirmation',
      performance: { response_time_ms: 100 },
    }] },
  };
  const perf = derive_obligations(artifacts, CATALOG)
    .filter((o) => o['family'] === 'quality' && o['dimension_id'] === 'PERF');
  assert.ok(perf.length > 0);
  for (const obligation of perf) {
    assert.equal(obligation['status'], 'pending');
    assert.equal(Boolean(obligation['question']), true);
  }
});

test('security pending confirmation is pending', () => {
  const artifacts = {
    requirement_ir: { requirements: [{
      id: 'REQ-S-PENDING', title: 'secure', description: 'd',
      type: 'functional', priority: 'P1',
      acceptance_criteria: ['ok'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'pending_confirmation',
      security: { authn: true },
    }] },
  };
  const security = derive_obligations(artifacts, CATALOG)
    .filter((o) => o['family'] === 'security');
  assert.ok(security.length > 0);
  for (const obligation of security) {
    assert.equal(obligation['status'], 'pending');
    assert.equal(Boolean(obligation['question']), true);
  }
});

test('time pending confirmation is pending', () => {
  const artifacts = {
    requirement_ir: { requirements: [{
      id: 'REQ-T-PENDING', title: 'time', description: 'd',
      type: 'functional', priority: 'P1',
      acceptance_criteria: ['ok'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'pending_confirmation',
      temporal_fields: [{
        field: 'expire_at', format: 'ISO-8601', timezone: 'UTC',
      }],
    }] },
  };
  const timezone = derive_obligations(artifacts, CATALOG)
    .filter((o) => o['family'] === 'time' && o['dimension_id'] === 'TZ');
  assert.ok(timezone.length > 0);
  for (const obligation of timezone) {
    assert.equal(obligation['status'], 'pending');
    assert.equal(Boolean(obligation['question']), true);
  }
});

test('i18n pending confirmation is pending', () => {
  const artifacts = {
    requirement_ir: { requirements: [{
      id: 'REQ-I-PENDING', title: 'i18n', description: 'd',
      type: 'functional', priority: 'P1',
      acceptance_criteria: ['ok'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'pending_confirmation',
      locale_fields: [{ field: 'name', unicode: true }],
    }] },
  };
  const unicodeItems = derive_obligations(artifacts, CATALOG)
    .filter((o) => o['family'] === 'i18n' && o['dimension_id'] === 'UNICODE');
  assert.ok(unicodeItems.length > 0);
  for (const obligation of unicodeItems) {
    assert.equal(obligation['status'], 'pending');
    assert.equal(Boolean(obligation['question']), true);
  }
});

test('interface and model factors are merged', () => {
  const parameters = extract_parameters({
    test_model_ir: { models: [{
      id: 'TM-MERGE', type: 'parameter_model',
      description: 'd',
      parameters: [{ name: 'model_factor', levels: [1, 2] }],
    }] },
    interface_ir: { interfaces: [{
      id: 'IF-MERGE',
      parameters: [{ name: 'iface_factor', enum: ['a', 'b'] }],
    }] },
  });
  assert.deepEqual(
    new Set(parameters['factors'].map((factor: any) => factor['name'])),
    new Set(['model_factor', 'iface_factor']),
  );
  assert.equal(parameters['source'], 'parameter_model');
});

test('deprecated interface generates no obligations', () => {
  const artifacts = interface_artifacts();
  artifacts['interface_ir']['interfaces'][0]['deprecated'] = true;
  const obligations = derive_obligations(artifacts, CATALOG);
  assert.equal(obligations.some((o) => o['family'] === 'interface'), false);
});

test('data relation without entities is pending', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-NO-ENTITIES', type: 'data_relation',
      description: 'no entities',
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const data = obligations.filter((o) => o['family'] === 'data');
  assert.ok(data.length > 0);
  assert.equal(data.every((o) => o['status'] === 'pending'), true);
  assert.equal(data.every((o) => Boolean(o['question'])), true);
});

test('all obligations have source refs', () => {
  const artifacts = {
    test_model_ir: { models: [
      {
        id: 'TM-NOREF', type: 'data_relation',
        description: 'd',
        entities: [{ name: 'order', fields: ['id'] }],
      },
      {
        id: 'TM-PARAM-NOREF', type: 'parameter_model',
        description: 'd',
        parameters: [
          { name: 'a', levels: [1, 2] },
          { name: 'b', levels: ['x', 'y'] },
        ],
      },
    ] },
    requirement_ir: { requirements: [{
      id: 'REQ-NOREF', title: 'no refs', description: 'd',
      type: 'functional', priority: 'P1',
      temporal_fields: [{ field: 'expire_at' }],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  assert.ok(obligations.length > 0);
  for (const obligation of obligations) {
    assert.equal(Boolean(obligation['source_refs']), true, obligation['obligation_id']);
  }
});

test('scalar temporal and locale fields are pending', () => {
  const artifacts = {
    requirement_ir: { requirements: [{
      id: 'REQ-SCALAR', title: 'scalar', description: 'd',
      type: 'functional', priority: 'P1',
      acceptance_criteria: ['ok'], source_refs: SOURCE,
      trust_level: 'explicit_requirement', confidence: 1.0,
      status: 'active',
      temporal_fields: 'expire_at',
      locale_fields: 'currency_code',
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  assert.equal(
    obligations.some((o) => o['family'] === 'time' && o['status'] === 'pending'),
    true,
  );
  assert.equal(
    obligations.some((o) => o['family'] === 'i18n' && o['status'] === 'pending'),
    true,
  );
});

test('parameter model schema accepts l4 fields', () => {
  const data = {
    ...envelope('TM-IR-L4', 'test_model_ir'),
    models: [{
      id: 'TM-L4', type: 'parameter_model',
      description: 'checkout',
      parameters: [
        { name: 'channel', levels: ['web', 'app'] },
        { name: 'currency', levels: ['CNY', 'USD'] },
      ],
      strength: 2,
      constraints: [],
    }],
  };
  const errors = validateArtifact(
    data, repoPath('schemas', 'test-model-ir.schema.json'), SCHEMAS,
  );
  assert.deepEqual(errors, []);
});

// ---- TierPropagationTest ---------------------------------------------------

function tierRequirement(requirementId = 'REQ-1', priority = 'P0', extra: any = {}): any {
  return {
    id: requirementId, title: 't', description: 'd',
    type: 'functional', priority,
    acceptance_criteria: ['ok'], source_refs: SOURCE,
    trust_level: 'explicit_requirement', confidence: 1.0,
    status: 'active', ...extra,
  };
}

test('state model inherits source requirement tier', () => {
  const artifacts = {
    requirement_ir: { requirements: [tierRequirement()] },
    test_model_ir: { models: [{
      id: 'TM-STATE', type: 'state_transition',
      requirement_ids: ['REQ-1'],
      states: ['NEW', 'PAID'],
      transitions: [{
        from_state: 'NEW', event: 'PAY', to_state: 'PAID',
      }],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const state = obligations.filter((o) => o['family'] === 'state');
  assert.ok(state.length > 0);
  assert.equal(state.every((o) => o['risk_level'] === 'CRITICAL'), true);
});

test('interface criticality raises tier', () => {
  const artifacts = {
    requirement_ir: { requirements: [tierRequirement('REQ-1', 'P3')] },
    interface_ir: { interfaces: [{
      id: 'IF-1', operation_id: 'IF-1',
      method: 'GET', path: '/orders',
      responses: { '200': { description: 'ok' } },
      requirement_ids: ['REQ-1'],
      interface_criticality: 'CRITICAL',
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const iface = obligations.filter((o) => o['family'] === 'interface');
  assert.ok(iface.length > 0);
  assert.equal(
    iface.every((o) => o['risk_level'] === 'CRITICAL'),
    true,
    JSON.stringify([...new Set(iface.map((o) => o['risk_level']))]),
  );
});

test('data obligations inherit requirement priority', () => {
  const artifacts = {
    requirement_ir: { requirements: [tierRequirement('REQ-1', 'P0', {
      data_constraints: [{
        entity: 'order', field: 'order_no',
        constraint: 'unique',
      }],
    })] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const data = obligations.filter((o) => o['family'] === 'data');
  assert.ok(data.length > 0);
  assert.equal(data.every((o) => o['risk_level'] === 'CRITICAL'), true);
});

test('merge risk obligations raises and adds', () => {
  const artifacts: any = {
    requirement_ir: { requirements: [
      tierRequirement('REQ-1', 'P1', {
        boundaries: [{ field: 'amount', min: 0, max: 10 }],
      }),
    ] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const ledger = build_ledger(
    obligations, artifacts, { catalog_version: '1.0.0' },
  );
  assert.equal(ledger['obligations'].every((o: any) => o['risk_level'] === 'HIGH'), true);
  artifacts['risk_ir'] = { risks: [{
    id: 'RISK-1', level: 'CRITICAL',
    affected_requirements: ['REQ-1'],
  }] };
  const [merged, stats] = merge_risk_obligations(ledger, artifacts, CATALOG);
  assert.ok(stats['raised']);
  assert.equal(merged['obligations'].every((o: any) => o['risk_level'] === 'CRITICAL'), true);
  assert.equal(
    merged['summary']['by_risk_tier']['CRITICAL']['total'],
    merged['obligations'].length,
  );
});

// ---- PermissionOwnershipTest ----------------------------------------------

test('ownership own normalizes to owner without phantom deny', () => {
  const artifacts = {
    test_model_ir: { models: [{
      id: 'TM-OWN', type: 'role_permission',
      roles: ['CLERK'],
      permissions: [{
        role: 'CLERK', action: 'viewOrder',
        ownership: 'own', effect: 'allow',
      }],
    }] },
  };
  const obligations = derive_obligations(artifacts, CATALOG);
  const items = new Set(
    obligations.filter((o) => o['family'] === 'permission').map((o) => o['coverage_item']),
  );
  assert.equal(items.has('allow_owner'), true);
  assert.equal(items.has('deny'), false);
  assert.equal(items.has('deny_other'), false);
});

// ---- ExclusionTest ---------------------------------------------------------

test('deprecated sources are recorded during derivation', () => {
  const artifacts = {
    requirement_ir: { requirements: [
      {
        id: 'REQ-OLD', title: 'old', description: 'd',
        type: 'functional', priority: 'P0',
        acceptance_criteria: ['ok'], source_refs: SOURCE,
        trust_level: 'explicit_requirement',
        confidence: 1.0, status: 'deprecated',
      },
      {
        id: 'REQ-1', title: 't', description: 'd',
        type: 'functional', priority: 'P0',
        acceptance_criteria: ['ok'], source_refs: SOURCE,
        trust_level: 'explicit_requirement',
        confidence: 1.0, status: 'active',
        boundaries: [{ field: 'amount', min: 1 }],
      },
    ] },
  };
  const ledger = build_ledger(
    derive_obligations(artifacts, CATALOG),
    artifacts,
    { catalog_version: '1.0.0', exclusions: collect_exclusions(artifacts) },
  );
  assert.equal(
    ledger['exclusions'].some(
      (entry: any) => entry['row_id'] === 'REQ-OLD' && entry['reason'] === 'deprecated',
    ),
    true,
  );
  assert.equal(
    ledger['obligations'].some((o: any) => (o['target'] ?? {})['id'] === 'REQ-OLD'),
    false,
  );
});

test('model related_requirements link obligations to requirement tier', () => {
  const artifacts = {
    requirement_ir: { requirements: [tierRequirement('REQ-1', 'P0')] },
    test_model_ir: { models: [{
      id: 'TM-STATE-RELATED', type: 'state_transition',
      description: 'related requirements alias',
      related_requirements: ['REQ-1'],
      states: ['NEW', 'PAID'],
      transitions: [{
        from_state: 'NEW', event: 'PAY', to_state: 'PAID',
      }],
    }] },
  };
  const state = derive_obligations(artifacts, CATALOG)
    .filter((o) => o['family'] === 'state');
  assert.ok(state.length > 0);
  for (const obligation of state) {
    assert.deepEqual(obligation['target']['requirement_ids'], ['REQ-1']);
    assert.equal(obligation['risk_level'], 'CRITICAL');
  }
});

test('exception obligations from business rules carry requirement ids', () => {
  const artifacts = {
    requirement_ir: { requirements: [tierRequirement('REQ-1', 'P0')] },
    business_rule_ir: { rules: [{
      id: 'BR-1',
      content: 'rule',
      requirement_ids: ['REQ-1'],
      conditions: ['condition'],
      exceptions: ['操作超时'],
      source_refs: SOURCE,
      status: 'active',
    }] },
  };
  const exceptions = derive_obligations(artifacts, CATALOG)
    .filter((o) => o['family'] === 'exception');
  assert.ok(exceptions.length > 0);
  for (const obligation of exceptions) {
    assert.deepEqual(obligation['target']['requirement_ids'], ['REQ-1']);
  }
});
