import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface GateDetail {
  id: string;
  status: string;
  checked_at: string | null;
  blockers: string[];
  warnings: string[];
}

export interface CoverageObligationRow {
  id: string;
  coverageItem: string;
  riskLevel: string;
  status: string;
  testPointIds: string[];
  testCaseIds: string[];
}

export interface CoverageSummary {
  counts: {
    covered: number;
    waived: number;
    notApplicable: number;
    uncovered: number;
    pending: number;
    stale: number;
  };
  items: CoverageObligationRow[];
}

export interface GateView {
  items: GateDetail[];
  coverage: CoverageSummary | null;
  warnings: string[];
}

const GATE_FILE_RE = /^(?:E-)?(?:C-)?G\d+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function gateOrder(id: string): number {
  if (/^G\d+$/.test(id)) {
    return 0;
  }
  if (/^C-G\d+$/.test(id)) {
    return 1;
  }
  if (/^E-/.test(id)) {
    return 3;
  }
  return 2;
}

function compareGateIds(left: string, right: string): number {
  const rank = gateOrder(left) - gateOrder(right);
  if (rank !== 0) {
    return rank;
  }
  return left.localeCompare(right, 'en', { numeric: true });
}

async function readJsonObject(
  path: string,
  warnings: string[],
  label: string,
): Promise<Record<string, unknown> | null> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      warnings.push(`${label}: ${errorMessage(error)}`);
    }
    return null;
  }
  try {
    const data = JSON.parse(text) as unknown;
    if (!isRecord(data)) {
      warnings.push(`${label}: expected a JSON object`);
      return null;
    }
    return data;
  } catch (error) {
    warnings.push(`${label}: ${errorMessage(error)}`);
    return null;
  }
}

function coverageBucket(
  status: string,
): keyof CoverageSummary['counts'] | null {
  switch (status) {
    case 'covered':
    case 'point_covered':
      return 'covered';
    case 'waived':
      return 'waived';
    case 'not_applicable':
    case 'not_applicable_proposed':
      return 'notApplicable';
    case 'uncovered':
      return 'uncovered';
    case 'pending':
      return 'pending';
    case 'stale':
      return 'stale';
    default:
      return null;
  }
}

function coverageSummary(data: Record<string, unknown>): CoverageSummary {
  const counts: CoverageSummary['counts'] = {
    covered: 0,
    waived: 0,
    notApplicable: 0,
    uncovered: 0,
    pending: 0,
    stale: 0,
  };
  const items: CoverageObligationRow[] = [];
  const obligations = Array.isArray(data.obligations) ? data.obligations : [];
  for (const entry of obligations) {
    if (!isRecord(entry)) {
      continue;
    }
    const status = asString(entry.status) ?? '';
    const bucket = coverageBucket(status);
    if (bucket !== null) {
      counts[bucket] += 1;
    }
    const coveredBy = isRecord(entry.covered_by) ? entry.covered_by : {};
    items.push({
      id: asString(entry.obligation_id) ?? asString(entry.id) ?? '',
      coverageItem: asString(entry.coverage_item) ?? '',
      riskLevel: asString(entry.risk_level) ?? '',
      status,
      testPointIds: asStringArray(coveredBy.test_point_ids),
      testCaseIds: asStringArray(coveredBy.test_case_ids),
    });
  }
  return { counts, items };
}

export async function gateView(runDir: string): Promise<GateView> {
  const warnings: string[] = [];
  const run = await readJsonObject(join(runDir, 'run.json'), warnings, 'run.json');
  const recorded = isRecord(run?.gates) ? run.gates : {};
  const ids = new Set<string>(
    Object.keys(recorded).filter((id) => GATE_FILE_RE.test(id)),
  );
  try {
    for (const name of await readdir(join(runDir, 'gates'))) {
      const id = name.endsWith('.json') ? name.slice(0, -'.json'.length) : '';
      if (GATE_FILE_RE.test(id)) {
        ids.add(id);
      }
    }
  } catch {
    // No gates directory yet is a normal state for a fresh run.
  }

  const items: GateDetail[] = [];
  for (const id of [...ids].sort(compareGateIds)) {
    const recordedStatus = asString(recorded[id]);
    const detail = await readJsonObject(
      join(runDir, 'gates', `${id}.json`),
      warnings,
      `${id}.json`,
    );
    if (detail !== null) {
      items.push({
        id,
        status: asString(detail.status) ?? recordedStatus ?? 'pending',
        checked_at: asString(detail.checked_at),
        blockers: asStringArray(detail.blockers),
        warnings: asStringArray(detail.warnings),
      });
    } else {
      items.push({
        id,
        status: recordedStatus ?? 'pending',
        checked_at: null,
        blockers: [],
        warnings: [],
      });
    }
  }

  const ledger = await readJsonObject(
    join(runDir, 'artifacts', 'coverage-obligation-ir.json'),
    warnings,
    'coverage-obligation-ir.json',
  );

  return {
    items,
    coverage: ledger === null ? null : coverageSummary(ledger),
    warnings,
  };
}
