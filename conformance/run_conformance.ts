#!/usr/bin/env node
/** 对照 M0 一致性不变量检查运行目录。 */
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadJson } from '../tools/atd/common.js';
import { check_gate } from '../tools/atd/gate.js';
import { build_traceability } from '../tools/atd/traceability.js';
import { schemaForArtifact, validateArtifact } from '../tools/atd/validate.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMAS_DIR = join(ROOT, 'schemas');
const INVARIANTS = join(ROOT, 'conformance', 'expected', 'invariants.json');

type Obj = Record<string, unknown>;

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asObj(value: unknown): Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Obj)
    : {};
}

function isFile(path: string): boolean {
  try {
    return existsSync(path);
  } catch {
    return false;
  }
}

function loadArtifacts(runDir: string): Record<string, Obj> {
  const artifacts: Record<string, Obj> = {};
  let names: string[];
  try {
    names = readdirSync(join(runDir, 'artifacts')).sort();
  } catch {
    return artifacts;
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    let data: Obj;
    try {
      data = loadJson(join(runDir, 'artifacts', name));
    } catch {
      continue;
    }
    const artifactType = data['artifact_type'];
    if (artifactType && artifactType !== 'traceability') {
      const key = String(artifactType);
      if (!(key in artifacts)) artifacts[key] = data;
    }
  }
  return artifacts;
}

const OBLIGATION_STATUSES = [
  'uncovered',
  'point_covered',
  'covered',
  'not_applicable_proposed',
  'not_applicable',
  'pending',
  'waived',
  'stale',
] as const;
const HIGH_RISK = new Set(['CRITICAL', 'HIGH']);

function obligations(ledger: Obj): Obj[] {
  const rows = ledger['obligations'];
  return list(rows)
    .filter((row): row is Obj => asObj(row) === row && row !== null)
    .map(asObj);
}

function obligationId(obligation: Obj): string {
  return String(obligation['obligation_id'] || '<unknown>');
}

function statusCounts(rows: Obj[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const status of OBLIGATION_STATUSES) counts[status] = 0;
  counts['total'] = rows.length;
  for (const row of rows) {
    const status = row['status'];
    if (typeof status === 'string' && status in counts) {
      counts[status] += 1;
    }
  }
  return counts;
}

function expectedBucket(rows: Obj[]): Record<string, number> {
  const counts = statusCounts(rows);
  counts['applicable'] =
    counts['total'] - counts['not_applicable'] - counts['waived'];
  return counts;
}

function compareBucket(
  label: string,
  declared: unknown,
  expected: Record<string, number>,
  problems: string[],
): void {
  if (typeof declared !== 'object' || declared === null || Array.isArray(declared)) {
    problems.push(`coverage: missing summary.${label}`);
    return;
  }
  const record = declared as Obj;
  for (const field of ['total', ...OBLIGATION_STATUSES, 'applicable']) {
    if (!(field in record)) {
      problems.push(`coverage: summary.${label}.${field} missing`);
    } else if (record[field] !== expected[field]) {
      problems.push(
        `coverage: summary.${label}.${field}=${String(record[field])} ` +
          `!= detail=${expected[field]}`,
      );
    }
  }
}

function checkSummaryCounts(ledger: Obj, rows: Obj[]): string[] {
  const summary = ledger['summary'];
  if (typeof summary !== 'object' || summary === null || Array.isArray(summary)) {
    return ['coverage: missing summary'];
  }
  const summaryRecord = summary as Obj;
  const problems: string[] = [];

  const expected = statusCounts(rows);
  for (const key of ['total', ...OBLIGATION_STATUSES]) {
    if (!(key in summaryRecord)) {
      problems.push(`coverage: summary.${key} missing`);
    } else if (summaryRecord[key] !== expected[key]) {
      problems.push(
        `coverage: summary.${key}=${String(summaryRecord[key])} ` +
          `!= detail=${expected[key]}`,
      );
    }
  }

  const byDisposition = summaryRecord['by_disposition'];
  if (
    typeof byDisposition !== 'object' ||
    byDisposition === null ||
    Array.isArray(byDisposition)
  ) {
    problems.push('coverage: missing summary.by_disposition');
  } else {
    const disposition = byDisposition as Obj;
    for (const status of OBLIGATION_STATUSES) {
      if (!(status in disposition)) {
        problems.push(
          `coverage: summary.by_disposition.${status} missing`,
        );
      } else if (disposition[status] !== expected[status]) {
        problems.push(
          `coverage: summary.by_disposition.${status}=` +
            `${String(disposition[status])} != detail=${expected[status]}`,
        );
      }
    }
    for (const key of Object.keys(disposition)) {
      if (
        !(OBLIGATION_STATUSES as readonly string[]).includes(key) &&
        disposition[key] !== 0
      ) {
        problems.push(
          `coverage: unexpected summary.by_disposition.${key}`,
        );
      }
    }
  }

  const checkBreakdown = (name: string, field: string): void => {
    const breakdown = summaryRecord[name];
    if (
      typeof breakdown !== 'object' ||
      breakdown === null ||
      Array.isArray(breakdown)
    ) {
      problems.push(`coverage: missing summary.${name}`);
      return;
    }
    const record = breakdown as Obj;
    const grouped = new Map<string, Obj[]>();
    for (const row of rows) {
      const key = String(row[field] || '');
      const bucket = grouped.get(key);
      if (bucket) bucket.push(row);
      else grouped.set(key, [row]);
    }
    for (const [key, bucket] of grouped) {
      if (!(key in record)) {
        problems.push(`coverage: missing summary.${name}.${key}`);
        continue;
      }
      compareBucket(
        `${name}.${key}`,
        record[key],
        expectedBucket(bucket),
        problems,
      );
    }
    for (const key of Object.keys(record)) {
      if (!grouped.has(key)) {
        problems.push(`coverage: unexpected summary.${name}.${key}`);
      }
    }
  };

  checkBreakdown('by_family', 'family');
  checkBreakdown('by_risk_tier', 'risk_level');
  return problems;
}

function coverageProfile(artifacts: Record<string, Obj>): string | null {
  const value = artifacts['coverage_profile'];
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Obj;
    const profile = record['coverage_profile'] || record['profile'];
    if (typeof profile === 'string') return profile;
  }
  for (const key of ['run', 'run_manifest', 'run_json', 'run_metadata']) {
    const row = artifacts[key];
    if (
      typeof row === 'object' &&
      row !== null &&
      !Array.isArray(row) &&
      typeof (row as Obj)['coverage_profile'] === 'string'
    ) {
      return String((row as Obj)['coverage_profile']);
    }
  }
  return null;
}

export function checkCoverageInvariants(
  artifacts: Record<string, Obj>,
  invariants: Obj,
): string[] {
  const config = invariants['coverage'];
  if (
    typeof config !== 'object' ||
    config === null ||
    Array.isArray(config)
  ) {
    return [];
  }
  const configRecord = config as Obj;
  if (coverageProfile(artifacts) === 'legacy') return [];
  const ledger = artifacts['coverage_obligation_ir'];
  if (
    typeof ledger !== 'object' ||
    ledger === null ||
    Array.isArray(ledger)
  ) {
    return [];
  }
  const ledgerRecord = ledger as Obj;

  const rows = obligations(ledgerRecord);
  const problems: string[] = [];

  if (configRecord['require_no_high_risk_uncovered_or_stale']) {
    for (const obligation of rows) {
      if (
        HIGH_RISK.has(String(obligation['risk_level'])) &&
        new Set(['uncovered', 'stale']).has(String(obligation['status']))
      ) {
        problems.push(
          'coverage: ' +
            `${obligationId(obligation)} ` +
            `${String(obligation['risk_level'])} obligation is ` +
            `${String(obligation['status'])}`,
        );
      }
    }
  }

  if (configRecord['require_covered_has_case_evidence']) {
    for (const obligation of rows) {
      if (obligation['status'] !== 'covered') continue;
      const coveredBy = asObj(obligation['covered_by']);
      if (!list(coveredBy['test_case_ids']).length) {
        problems.push(
          'coverage: ' +
            `${obligationId(obligation)} covered without case evidence`,
        );
      }
    }
  }

  if (configRecord['require_high_risk_na_has_waiver']) {
    for (const obligation of rows) {
      if (!HIGH_RISK.has(String(obligation['risk_level']))) continue;
      const status = obligation['status'];
      if (
        status !== 'not_applicable' &&
        status !== 'not_applicable_proposed'
      ) {
        continue;
      }
      const disposition = asObj(obligation['disposition']);
      const hasWaiver = Boolean(
        disposition['waiver_id'] || disposition['approved_by'],
      );
      const confirmed = disposition['confirmed'] === true;
      if (status === 'not_applicable_proposed' && !hasWaiver) {
        problems.push(
          'coverage: ' +
            `${obligationId(obligation)} high-risk N/A ` +
            'without approved waiver',
        );
      } else if (status === 'not_applicable' && !(confirmed || hasWaiver)) {
        problems.push(
          'coverage: ' +
            `${obligationId(obligation)} high-risk N/A ` +
            'is not confirmed',
        );
      }
    }
  }

  if (configRecord['require_no_high_risk_pending']) {
    for (const obligation of rows) {
      if (
        HIGH_RISK.has(String(obligation['risk_level'])) &&
        obligation['status'] === 'pending'
      ) {
        problems.push(
          'coverage: ' +
            `${obligationId(obligation)} ` +
            `${String(obligation['risk_level'])} obligation is pending`,
        );
      }
    }
  }

  if (configRecord['require_unique_obligation_ids']) {
    const counts = new Map<string, number>();
    for (const obligation of rows) {
      const id = obligationId(obligation);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    for (const [id, count] of counts) {
      if (count > 1) {
        problems.push(
          `coverage: duplicate obligation_id ${id} (${count})`,
        );
      }
    }
  }

  if (configRecord['require_summary_matches_details']) {
    problems.push(...checkSummaryCounts(ledgerRecord, rows));
  }

  return problems;
}

function main(argv: string[]): number {
  let runDir: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '-h' || flag === '--help') {
      console.log('usage: run_conformance.ts --run-dir RUN_DIR');
      return 0;
    }
    if (flag === '--run-dir') {
      const value = argv[index + 1];
      if (value === undefined) return 2;
      runDir = value;
      index += 1;
    } else if (flag.startsWith('--run-dir=')) {
      runDir = flag.slice('--run-dir='.length);
    } else {
      return 2;
    }
  }
  if (runDir === null) {
    console.error('run_conformance.ts: error: --run-dir is required');
    return 2;
  }

  const invariants = asObj(loadJson(INVARIANTS));
  const artifacts = loadArtifacts(runDir);
  const runPath = join(runDir, 'run.json');
  let runMetadata: Obj | null = null;
  if (isFile(runPath)) {
    try {
      runMetadata = loadJson(runPath);
    } catch {
      runMetadata = null;
    }
  }
  const gateArtifacts: Record<string, Obj> = { ...artifacts };
  if (runMetadata !== null) {
    // 让门禁和覆盖不变量读取 run.json 的 coverage_profile。
    gateArtifacts['run'] = runMetadata;
  }
  const problems: string[] = [];

  for (const artifactType of list(invariants['required_artifacts'])) {
    if (!(String(artifactType) in artifacts)) {
      problems.push(`missing artifact: ${String(artifactType)}`);
    }
  }

  for (const [artifactType, data] of Object.entries(artifacts)) {
    let schema: string;
    try {
      schema = schemaForArtifact(artifactType, SCHEMAS_DIR);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
      continue;
    }
    for (const error of validateArtifact(data, schema, SCHEMAS_DIR)) {
      problems.push(`${artifactType}: ${error}`);
    }
  }

  const traceability = build_traceability(artifacts);
  const traceabilityConfig = asObj(invariants['traceability']);
  if (traceabilityConfig['require_no_orphan_cases']) {
    for (const caseId of list(traceability['orphans']['test_cases'])) {
      problems.push(`orphan test case: ${String(caseId)}`);
    }
  }

  problems.push(...checkCoverageInvariants(gateArtifacts, invariants));

  const g1 = check_gate('G1', gateArtifacts);
  if (g1['status'] !== invariants['expected_gate_g1']) {
    problems.push(
      `G1 expected ${String(invariants['expected_gate_g1'])}, ` +
        `got ${String(g1['status'])}`,
    );
  }

  const result = {
    fixture: invariants['fixture_id'],
    run_dir: runDir,
    g1: g1['status'],
    traceability: traceability['coverage'],
    problems,
  };
  console.log(JSON.stringify(result, null, 2));
  return problems.length === 0 ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
