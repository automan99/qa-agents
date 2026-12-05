import assert from 'node:assert/strict';
import test from 'node:test';

import { buildChangeSet } from '../change_set.js';

type Obj = Record<string, any>;

function actions(result: Obj): Record<string, string> {
  const map: Record<string, string> = {};
  for (const item of result['changes']) {
    map[item['asset_id']] = item['action'];
  }
  return map;
}

test('classifies unchanged modified added obsolete', () => {
  const base = {
    'TC-1': { title: 'old' },
    'TC-2': { title: 'same' },
    'TC-3': { title: 'remove' },
  };
  const candidate = {
    'TC-1': { title: 'new' },
    'TC-2': { title: 'same' },
    'TC-4': { title: 'add' },
  };
  const result = buildChangeSet(base, candidate, { affected_assets: [] });
  assert.deepEqual(actions(result), {
    'TC-1': 'MODIFIED',
    'TC-2': 'UNCHANGED',
    'TC-3': 'OBSOLETE',
    'TC-4': 'ADDED',
  });
  assert.equal(result['review_status'], 'PENDING');
});

test('impact review required overrides', () => {
  const base = { 'TC-1': { title: 'old' } };
  const candidate = { 'TC-1': { title: 'new' } };
  const impact = {
    affected_assets: [{ asset_id: 'TC-1', impact_type: 'REVIEW_REQUIRED' }],
  };
  const result = buildChangeSet(base, candidate, impact);
  assert.equal(result['changes'][0]['action'], 'REVIEW_REQUIRED');
});

test('impact obsolete marks existing asset', () => {
  const base = { 'TC-1': { title: 'old' } };
  const candidate = { 'TC-1': { title: 'old' } };
  const impact = {
    affected_assets: [{ asset_id: 'TC-1', impact_type: 'OBSOLETE' }],
  };
  const result = buildChangeSet(base, candidate, impact);
  assert.equal(result['changes'][0]['action'], 'OBSOLETE');
});

test('add required maps to review required', () => {
  const base = { 'TC-1': { title: 'same' } };
  const candidate = { 'TC-1': { title: 'same' } };
  const impact = {
    affected_assets: [{ asset_id: 'TC-1', impact_type: 'ADD_REQUIRED' }],
  };
  const result = buildChangeSet(base, candidate, impact);
  assert.equal(result['changes'][0]['action'], 'REVIEW_REQUIRED');
});
