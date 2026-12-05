import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';

import { stringify as yamlStringify } from 'yaml';

import {
  checkRuleCompliance,
  loadRules,
  selectRules,
  validateRules,
} from '../rules.js';
import type { Obj } from '../rules.js';
import { repoPath, runCli, tempDir } from './helpers.js';

function rule(ruleId: string, scope = 'global', overrides: Obj = {}): Obj {
  return {
    id: ruleId,
    name: ruleId,
    scope,
    type: 'mandatory',
    priority: 100,
    instruction: ['do_it'],
    validation: [],
    enabled: true,
    ...overrides,
  };
}

test('test_load_and_validate_repo_rules', () => {
  const rules = loadRules(repoPath('rules'));
  assert.ok(rules.length >= 3);
  assert.deepEqual(validateRules(rules), []);
});

test('test_duplicate_rule_id_is_invalid', () => {
  const errors = validateRules([rule('QA-1'), rule('QA-1')]);
  assert.ok(errors.some((error) => error.includes('重复')));
});

test('test_select_rules_by_scope_and_enabled', () => {
  const rules = [
    rule('QA-GLOBAL', 'global'),
    rule('QA-PROJECT', 'project'),
    rule('QA-DISABLED', 'global', { enabled: false }),
  ];
  const selected = selectRules(rules, ['global']);
  assert.deepEqual(
    selected.map((item) => item['id']),
    ['QA-GLOBAL'],
  );
});

test('test_compliance_requirement_source_refs', () => {
  const errors = checkRuleCompliance(
    rule('QA-TRACE', 'global', {
      validation: ['requirement_source_refs_non_empty'],
    }),
    {
      requirement_ir: {
        requirements: [{ id: 'REQ-1', source_refs: [] }],
      },
    },
  );
  assert.ok(errors.some((error) => error.includes('REQ-1')));
});

test('test_compliance_case_expected_results', () => {
  const errors = checkRuleCompliance(
    rule('QA-CASE', 'global', {
      validation: ['case_expected_results_non_empty'],
    }),
    {
      test_case_ir: {
        test_cases: [{ case_id: 'TC-1', expected_results: [] }],
      },
    },
  );
  assert.ok(errors.some((error) => error.includes('TC-1')));
});

test('test_compliance_boundary_point', () => {
  const errors = checkRuleCompliance(
    rule('QA-COV', 'global', {
      validation: ['boundary_point_exists_for_boundary_requirement'],
    }),
    {
      requirement_ir: {
        requirements: [{ id: 'REQ-1', boundaries: [{ min: 1 }] }],
      },
      test_point_ir: {
        test_points: [
          {
            id: 'TP-1',
            requirement_ids: ['REQ-1'],
            category: 'positive',
          },
        ],
      },
    },
  );
  assert.ok(errors.some((error) => error.includes('REQ-1')));
});

test('test_forbidden_terms_are_checked', () => {
  const forbidden = rule('QA-FORBID', 'project', {
    type: 'forbidden',
    validation: ['forbidden_terms_absent'],
    terms: ['vector_only'],
    artifact_types: ['strategy_ir'],
  });
  const errors = checkRuleCompliance(forbidden, {
    strategy_ir: {
      methods: [{ name: 'vector_only' }],
    },
  });
  assert.ok(errors.some((error) => error.includes('vector_only')));
});

test('test_forbidden_terms_respect_artifact_types', () => {
  const forbidden = rule('QA-FORBID', 'project', {
    type: 'forbidden',
    validation: ['forbidden_terms_absent'],
    terms: ['vector_only'],
    artifact_types: ['strategy_ir'],
  });
  const errors = checkRuleCompliance(forbidden, {
    requirement_ir: { description: 'vector_only' },
  });
  assert.deepEqual(errors, []);
});

test('test_invalid_priority_and_overrides_are_rejected', () => {
  const errors = validateRules([
    rule('QA-1', 'global', { priority: 'high' }),
    rule('QA-2', 'global', { overrides: 'QA-1' }),
  ]);
  assert.ok(errors.some((error) => error.includes('priority')));
  assert.ok(errors.some((error) => error.includes('overrides')));
});

test('test_select_rules_cli', async (t) => {
  const tmp = await tempDir(t);
  const root = join(tmp.path, 'rules');
  const { mkdir, writeFile } = await import('node:fs/promises');
  await mkdir(join(root, 'global'), { recursive: true });
  await writeFile(
    join(root, 'global', 'QA-1.yaml'),
    yamlStringify(rule('QA-1')),
    'utf8',
  );
  const result = await runCli([
    'select-rules',
    '--rules-root',
    root,
    '--scope',
    'global',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const selected = JSON.parse(result.stdout) as Obj[];
  assert.deepEqual(
    selected.map((item) => item['id']),
    ['QA-1'],
  );
});
