import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ValueError,
  evaluate_predicate,
  load_catalog,
  load_catalog_dict,
} from '../coverage.js';
import { repoPath } from './helpers.js';

test('repo catalog loads initial families', () => {
  const catalog = load_catalog(repoPath('coverage', 'catalog.yaml'));
  assert.equal(catalog['catalog_version'], '1.0.0');
  assert.deepEqual(
    new Set(catalog['families'].map((family: any) => family['id'])),
    new Set([
      'requirement', 'functional', 'boundary', 'exception',
      'decision', 'state', 'permission', 'data', 'interface',
      'quality', 'security', 'time', 'i18n',
    ]),
  );
});

test('duplicate dimension id is rejected', () => {
  const catalog = load_catalog(repoPath('coverage', 'catalog.yaml'));
  catalog['families'][0]['dimensions'].push({ ...catalog['families'][0]['dimensions'][0] });
  assert.throws(() => load_catalog_dict(catalog), ValueError);
});

test('unknown predicate is rejected', () => {
  const catalog = load_catalog(repoPath('coverage', 'catalog.yaml'));
  catalog['families'][0]['dimensions'][0]['applies_when'] = 'no_such_predicate';
  assert.throws(() => load_catalog_dict(catalog), ValueError);
});

test('zero boundary value counts as present', () => {
  const artifacts = {
    requirement_ir: {
      requirements: [
        {
          id: 'REQ-1',
          boundaries: [{ field: 'amount', min: 0 }],
        },
      ],
    },
  };
  assert.equal(evaluate_predicate('has_ordered_boundary', artifacts, {}), true);
});

test('zero schema boundary counts as present', () => {
  const artifacts = {
    interface_ir: {
      interfaces: [
        {
          id: 'IF-1',
          parameters: [
            { name: 'page', schema: { minimum: 0, minLength: 0 } },
          ],
        },
      ],
    },
  };
  assert.equal(evaluate_predicate('has_ordered_boundary', artifacts, {}), true);
});
