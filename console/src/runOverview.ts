import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConsoleConfig } from './config.js';

export interface ExecutionModuleSummary {
  name: string;
  total: number;
  passed: number;
  failed: number;
}

export interface ExecutionFailure {
  caseId: string;
  message: string | null;
}

export interface ExecutionSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  error: number;
  blocked: number;
  passRate: number;
  coverageRate: number | null;
  modules: ExecutionModuleSummary[];
  failures: ExecutionFailure[];
  reportPaths: string[];
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number;
}

export interface TestPointSummary {
  total: number;
  covered: number;
  notApplicable: number;
  uncovered: number;
}

export interface RequirementRef {
  path: string;
  name: string;
}

export interface RunOverview {
  execution: ExecutionSummary | null;
  testPoints: TestPointSummary | null;
  testCaseCount: number | null;
  automationFileCount: number | null;
  requirement: RequirementRef | null;
  warnings: string[];
}

const EXECUTION_REPORT = 'execution-report-ir.json';
const TEST_CASE_IR = 'test-case-ir.json';
const TEST_POINT_IR = 'test-point-ir.json';
const AUTOMATION_COVERAGE = 'automation-coverage-ir.json';
const CODE_MANIFEST = 'code-manifest.json';
const UNASSIGNED_MODULE = '未分模块';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readJsonFile(
  path: string,
  label: string,
  warnings: string[],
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

async function readArtifact(
  runDir: string,
  file: string,
  warnings: string[],
): Promise<Record<string, unknown> | null> {
  return readJsonFile(join(runDir, 'artifacts', file), file, warnings);
}

function caseModules(data: Record<string, unknown> | null): Map<string, string> {
  const modules = new Map<string, string>();
  const cases = Array.isArray(data?.test_cases) ? data.test_cases : [];
  for (const entry of cases) {
    if (!isRecord(entry)) {
      continue;
    }
    const caseId = asString(entry.case_id);
    const module = asString(entry.module);
    if (caseId !== null && module !== null) {
      modules.set(caseId, module);
    }
  }
  return modules;
}

function coverageRate(
  data: Record<string, unknown> | null,
): number | null {
  const summary = isRecord(data?.summary) ? data.summary : {};
  const total = asNumber(summary.total);
  const verified = asNumber(summary.verified);
  if (total === null || verified === null || total <= 0) {
    return null;
  }
  return Math.round((verified / total) * 100);
}

function executionSummary(
  report: Record<string, unknown> | null,
  modulesByCase: Map<string, string>,
  coverage: Record<string, unknown> | null,
): ExecutionSummary | null {
  if (report === null) {
    return null;
  }
  const runs = Array.isArray(report.runs) ? report.runs : [];
  let total = 0;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let error = 0;
  let blocked = 0;
  let durationMs = 0;
  let startedAt: string | null = null;
  let finishedAt: string | null = null;
  const reportPaths = new Set<string>([`artifacts/${EXECUTION_REPORT}`]);
  const failures: ExecutionFailure[] = [];
  const moduleTotals = new Map<
    string,
    { total: number; passed: number; failed: number }
  >();

  for (const run of runs) {
    if (!isRecord(run)) {
      continue;
    }
    const started = asString(run.started_at);
    const finished = asString(run.finished_at);
    if (started !== null && (startedAt === null || started < startedAt)) {
      startedAt = started;
    }
    if (finished !== null && (finishedAt === null || finished > finishedAt)) {
      finishedAt = finished;
    }
    const artifacts = Array.isArray(run.artifacts) ? run.artifacts : [];
    for (const artifact of artifacts) {
      if (isRecord(artifact)) {
        const path = asString(artifact.path);
        if (path !== null) {
          reportPaths.add(path);
        }
      }
    }
    const results = Array.isArray(run.results) ? run.results : [];
    for (const result of results) {
      if (!isRecord(result)) {
        continue;
      }
      const caseId = asString(result.case_id) ?? '';
      const status = asString(result.status) ?? '';
      const module = modulesByCase.get(caseId) ?? UNASSIGNED_MODULE;
      const bucket = moduleTotals.get(module) ?? {
        total: 0,
        passed: 0,
        failed: 0,
      };
      bucket.total += 1;
      total += 1;
      const duration = asNumber(result.duration_ms);
      if (duration !== null) {
        durationMs += duration;
      }
      if (status === 'passed') {
        passed += 1;
        bucket.passed += 1;
      } else if (
        status === 'failed' ||
        status === 'error' ||
        status === 'blocked'
      ) {
        failed += 1;
        bucket.failed += 1;
        failures.push({ caseId, message: asString(result.message) });
        if (status === 'error') {
          error += 1;
        } else if (status === 'blocked') {
          blocked += 1;
        }
      } else if (status === 'skipped') {
        skipped += 1;
      }
      moduleTotals.set(module, bucket);
    }
  }

  const modules: ExecutionModuleSummary[] = [...moduleTotals.entries()]
    .map(([name, value]) => ({ name, ...value }))
    .sort((left, right) =>
      left.name.localeCompare(right.name, 'zh-CN', { numeric: true }),
    );

  return {
    total,
    passed,
    failed,
    skipped,
    error,
    blocked,
    passRate: total > 0 ? Math.round((passed / total) * 100) : 0,
    coverageRate: coverageRate(coverage),
    modules,
    failures,
    reportPaths: [...reportPaths],
    startedAt,
    finishedAt,
    durationMs,
  };
}

function testPointSummary(
  data: Record<string, unknown> | null,
): TestPointSummary | null {
  if (data === null) {
    return null;
  }
  const points = Array.isArray(data.test_points) ? data.test_points : [];
  let total = 0;
  let covered = 0;
  let notApplicable = 0;
  for (const point of points) {
    if (!isRecord(point)) {
      continue;
    }
    total += 1;
    const status = asString(point.status) ?? '';
    if (status === 'covered' || status === 'point_covered') {
      covered += 1;
    } else if (
      status === 'not_applicable' ||
      status === 'not_applicable_proposed'
    ) {
      notApplicable += 1;
    }
  }
  return {
    total,
    covered,
    notApplicable,
    uncovered: Math.max(0, total - covered - notApplicable),
  };
}

function explicitRequirement(
  run: Record<string, unknown> | null,
): RequirementRef | null {
  const ingest = isRecord(run?.ingest) ? run.ingest : {};
  const candidates = [
    run?.requirement_path,
    run?.requirement,
    ingest.requirement_path,
    ingest.requirement,
  ];
  for (const candidate of candidates) {
    const path = asString(candidate)?.trim();
    if (!path) {
      continue;
    }
    const name = path.split('/').filter(Boolean).pop() ?? path;
    return { path, name };
  }
  return null;
}

export async function runOverview(
  _config: ConsoleConfig,
  runDir: string,
): Promise<RunOverview> {
  const warnings: string[] = [];
  const run = await readJsonFile(join(runDir, 'run.json'), 'run.json', warnings);
  const execution = await readArtifact(runDir, EXECUTION_REPORT, warnings);
  const testCases = await readArtifact(runDir, TEST_CASE_IR, warnings);
  const testPoints = await readArtifact(runDir, TEST_POINT_IR, warnings);
  const coverage = await readArtifact(runDir, AUTOMATION_COVERAGE, warnings);
  const manifest = await readArtifact(runDir, CODE_MANIFEST, warnings);

  const caseCount = Array.isArray(testCases?.test_cases)
    ? testCases.test_cases.length
    : null;
  const automationCount = Array.isArray(manifest?.files)
    ? manifest.files.length
    : null;

  return {
    execution: executionSummary(execution, caseModules(testCases), coverage),
    testPoints: testPointSummary(testPoints),
    testCaseCount: caseCount,
    automationFileCount: automationCount,
    requirement: explicitRequirement(run),
    warnings,
  };
}
