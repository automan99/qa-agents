import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  build_ledger,
  coverage_metrics,
  load_catalog,
  load_coverage_context,
  reconcile,
} from '../coverage.js';
import { validateArtifact } from '../validate.js';
import { repoPath } from './helpers.js';

const SCHEMAS = repoPath('schemas');
const CATALOG = load_catalog(repoPath('coverage', 'catalog.yaml'));

function obligation(status = 'uncovered', item = 'min'): any {
  return {
    obligation_id: 'COB-BOUNDARY-000000000000',
    origin: 'catalog', family: 'boundary', dimension_id: 'BVA',
    coverage_item: item, technique: 'boundary-value',
    target: { type: 'requirement', id: 'REQ-1', field: 'amount' },
    risk_level: 'HIGH',
    required_evidence: [
      { field: 'boundary_field', match: 'equals' },
      { field: 'boundary_value', match: 'equals' },
      { field: 'expected_outcome', match: 'non_empty' },
    ],
    expected_values: { boundary_field: 'amount', boundary_value: 200 },
    source_refs: [{ document: 'PRD-1' }],
    status, covered_by: { test_point_ids: [], test_case_ids: [] },
    disposition: null,
  };
}

test('ledger schema and summary', () => {
  const ledger = build_ledger([obligation()], {}, { catalog_version: '1.0.0' });
  const errors = validateArtifact(
    {
      ...ledger, artifact_id: 'COB-IR-1', artifact_type: 'coverage_obligation_ir',
      schema_version: '1.0', project_id: 'P1', task_id: 'T1',
      source_refs: [{ document: 'catalog' }],
      created_by: 'test', created_at: '2026-12-04T10:00:00Z',
      version: 1, content_hash: 'sha256:' + 'a'.repeat(64),
      status: 'draft', quality_status: 'pending',
    },
    repoPath('schemas', 'coverage-obligation-ir.schema.json'),
    SCHEMAS,
  );
  assert.deepEqual(errors, []);
  assert.equal(ledger['summary']['covered'], 0);
  assert.equal(ledger['summary']['uncovered'], 1);
});

test('point covered then covered', () => {
  let ledger = build_ledger([obligation()], {}, { catalog_version: '1.0.0' });
  const points = [{
    id: 'TP-1', coverage_obligation_ids: ['COB-BOUNDARY-000000000000'],
    coverage_evidence: [{
      obligation_id: 'COB-BOUNDARY-000000000000',
      boundary_field: 'amount', boundary_value: 200,
      expected_outcome: 'accepted',
    }],
  }];
  ledger = reconcile(ledger, points, [], [], []);
  assert.equal(ledger['obligations'][0]['status'], 'point_covered');
  const cases = [{
    case_id: 'TC-1',
    coverage_obligation_ids: ['COB-BOUNDARY-000000000000'],
    coverage_evidence: points[0]['coverage_evidence'],
    expected_results: ['accepted'],
  }];
  ledger = reconcile(ledger, points, cases, [], []);
  assert.equal(ledger['obligations'][0]['status'], 'covered');
  assert.equal(ledger['summary']['covered'], 1);
});

test('missing evidence is uncovered', () => {
  let ledger = build_ledger([obligation()], {}, { catalog_version: '1.0.0' });
  const points = [{
    id: 'TP-1',
    coverage_obligation_ids: ['COB-BOUNDARY-000000000000'],
    coverage_evidence: [],
  }];
  ledger = reconcile(ledger, points, [], [], []);
  assert.equal(ledger['obligations'][0]['status'], 'uncovered');
});

test('dispositions and metrics', () => {
  let ledger = build_ledger([obligation()], {}, { catalog_version: '1.0.0' });
  const dispositions = [{
    obligation_id: 'COB-BOUNDARY-000000000000',
    requested_disposition: 'not_applicable',
    rationale: 'no amount',
  }];
  const waivers = [{
    obligation_id: 'COB-BOUNDARY-000000000000',
    risk_level: 'HIGH', expires_at: '2099-01-01T00:00:00Z',
    approved_by: ['qa-lead'],
  }];
  // HIGH N/A without a verified waiver stays not_applicable_proposed
  ledger = reconcile(ledger, [], [], dispositions, []);
  assert.equal(ledger['obligations'][0]['status'], 'not_applicable_proposed');
  ledger = reconcile(ledger, [], [], dispositions, waivers);
  assert.equal(ledger['obligations'][0]['status'], 'waived');
});

test('obligation-level N/A proposal survives reconcile without disposition artifact', () => {
  const row = obligation();
  row['status'] = 'not_applicable_proposed';
  row['disposition'] = { requested: 'not_applicable', rationale: 'scope exclusion' };
  let ledger = build_ledger([row], {}, { catalog_version: '1.0.0' });
  ledger = reconcile(ledger, [], [], [], []);
  assert.equal(ledger['obligations'][0]['status'], 'not_applicable_proposed');
  assert.equal(ledger['obligations'][0]['disposition']['rationale'], 'scope exclusion');
});

test('stale after source change', () => {
  const ledger = build_ledger([obligation('covered')], {}, { catalog_version: '1.0.0' });
  ledger['source_artifact_hashes'] = { requirement_ir: 'sha256:old' };
  const result = reconcile(ledger, [], [], [], [], {
    source_hashes: { requirement_ir: 'sha256:new' },
  });
  assert.equal(result['obligations'][0]['status'], 'stale');
});

test('load context ignores unverified waiver artifact', () => {
  const ledger = build_ledger([obligation()], {}, { catalog_version: '1.0.0' });
  const artifacts = {
    coverage_obligation_ir: ledger,
    coverage_waiver: { waivers: [{
      obligation_id: 'COB-BOUNDARY-000000000000',
      risk_level: 'HIGH',
      expires_at: '2099-01-01T00:00:00Z',
      approved_by: ['qa-lead'],
    }] },
  };
  const context = load_coverage_context(artifacts);
  assert.equal(context['obligations'][0]['status'], 'uncovered');
  assert.deepEqual(context['waivers'], []);
  assert.equal(context['metrics']['obligation_evidence_coverage'], 0.0);
});

test('load context applies verified waivers', () => {
  const ledger = build_ledger([obligation()], {}, { catalog_version: '1.0.0' });
  const waiver = {
    obligation_id: 'COB-BOUNDARY-000000000000',
    risk_level: 'HIGH',
    expires_at: '2099-01-01T00:00:00Z',
    approved_by: ['qa-lead'],
  };
  const artifacts = {
    coverage_obligation_ir: ledger,
    coverage_waiver: { waivers: [waiver] },
    coverage_disposition_ir: { dispositions: [{
      obligation_id: 'COB-BOUNDARY-000000000000',
      requested_disposition: 'pending',
      rationale: 'environment unavailable',
    }] },
  };
  const context = load_coverage_context(artifacts, { verified_waivers: [waiver] });
  assert.equal(context['obligations'][0]['status'], 'waived');
  assert.deepEqual(context['waivers'], [waiver]);
  assert.equal(context['metrics']['obligation_disposition_completeness'], 1.0);
});

test('metrics guard controller rulings', () => {
  let ledger = build_ledger([
    obligation('covered'),
    {
      ...obligation(),
      obligation_id: 'COB-BOUNDARY-000000000002',
      status: 'pending',
    },
  ], {}, { catalog_version: '1.0.0' });
  let metrics = coverage_metrics(ledger);
  assert.equal(metrics['obligation_total'], 2);
  assert.equal(metrics['obligation_disposition_completeness'], 1.0);
  assert.equal(metrics['point_obligation_coverage'], 0.5);
  assert.equal(metrics['obligation_evidence_coverage'], 0.5);

  ledger = build_ledger([], {}, { catalog_version: '1.0.0' });
  metrics = coverage_metrics(ledger);
  for (const key of [
    'obligation_disposition_completeness',
    'point_obligation_coverage',
    'obligation_evidence_coverage',
    'tuple_coverage',
    'risk_coverage_weighted',
  ]) {
    assert.equal(metrics[key], 1.0, key);
  }
});
