import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from './errors.js';

export type ReportKind = 'design' | 'automation';

export interface RunReportSummary {
  kind: ReportKind;
  title: string;
  filename: string;
  available: boolean;
  generatedAt: string | null;
  gateId: string;
}

const MAX_REPORT_BYTES = 2 * 1024 * 1024;

const REPORTS: Record<ReportKind, { filename: string; title: string }> = {
  design: { filename: 'test-design-report.md', title: '测试设计报告' },
  automation: { filename: 'automation-report.md', title: '自动化测试报告' },
};

/**
 * 旧 run 没有 `workflow_plan` 时，任一自动化产物存在即可推断出自动化 step。
 * 这里只认 Spec §2 明确列出的稳定文件名。
 */
const AUTOMATION_ARTIFACT_FILES = [
  'automation-design-ir.json',
  'automation-plan-ir.json',
  'execution-report-ir.json',
  'automation-review-report.json',
  'publish-record.json',
  'automation-change-set.json',
] as const;

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readRunJson(runDir: string): Promise<Record<string, unknown>> {
  try {
    const text = await readFile(join(runDir, 'run.json'), 'utf8');
    const data: unknown = JSON.parse(text);
    return isDict(data) ? data : {};
  } catch {
    return {};
  }
}

interface ReportSignals {
  designExpected: boolean;
  automationExpected: boolean;
  designGateId: string;
  automationGateId: string;
}

function stepKindSignals(run: Record<string, unknown>): Set<string> {
  const plan = isDict(run['workflow_plan']) ? run['workflow_plan'] : null;
  const steps = plan && Array.isArray(plan['steps']) ? plan['steps'] : [];
  const kinds = new Set<string>();
  for (const step of steps) {
    if (!isDict(step)) {
      continue;
    }
    for (const key of ['kind', 'dag']) {
      const value = step[key];
      if (typeof value === 'string') {
        kinds.add(value);
      }
    }
  }
  return kinds;
}

interface AutomationArtifacts {
  any: boolean;
  changeSet: boolean;
}

async function automationArtifactsPresent(
  runDir: string,
): Promise<AutomationArtifacts> {
  const artifactsDir = join(runDir, 'artifacts');
  const presence = new Set<string>();
  await Promise.all(
    AUTOMATION_ARTIFACT_FILES.map(async (filename) => {
      try {
        await stat(join(artifactsDir, filename));
        presence.add(filename);
      } catch {
        // 缺失的产物不是错误，只是推断信号。
      }
    }),
  );
  return {
    any: presence.size > 0,
    changeSet: presence.has('automation-change-set.json'),
  };
}

async function inferReportSignals(
  runDir: string,
  run: Record<string, unknown>,
): Promise<ReportSignals> {
  const steps = stepKindSignals(run);
  const dag = typeof run['dag'] === 'string' ? run['dag'] : '';
  const profile =
    isDict(run['capability_profile']) &&
    isDict(run['capability_profile']['automation'])
      ? run['capability_profile']['automation']
      : null;
  const automationEnabled = profile?.['enabled'] === true;
  const scope = typeof profile?.['scope'] === 'string' ? profile['scope'] : '';

  const artifacts = await automationArtifactsPresent(runDir);

  const changeSignal = steps.has('change') || dag === 'change';
  const automationChangeSignal =
    steps.has('automation-change') || dag === 'automation-change';

  const automationExpected =
    steps.has('automation') ||
    automationChangeSignal ||
    (automationEnabled && scope !== 'off') ||
    artifacts.any ||
    dag === 'automation' ||
    dag === 'automation-change';

  const designExpected =
    steps.has('first-design') ||
    changeSignal ||
    dag === 'first-design' ||
    dag === 'change' ||
    !automationExpected;

  return {
    designExpected,
    automationExpected,
    designGateId: changeSignal ? 'C-G4' : 'G5',
    automationGateId:
      automationChangeSignal ||
      scope === 'incremental' ||
      artifacts.changeSet
        ? 'E-C-G5'
        : 'E-G5',
  };
}

async function summarizeReport(
  runDir: string,
  kind: ReportKind,
  gateId: string,
): Promise<RunReportSummary> {
  const meta = REPORTS[kind];
  const file = join(runDir, 'final', meta.filename);
  let available = false;
  let generatedAt: string | null = null;
  try {
    const info = await stat(file);
    if (info.isFile()) {
      available = true;
      generatedAt = info.mtime.toISOString();
    }
  } catch {
    available = false;
  }
  return {
    kind,
    title: meta.title,
    filename: meta.filename,
    available,
    generatedAt,
    gateId,
  };
}

export async function listRunReports(
  runDir: string,
): Promise<RunReportSummary[]> {
  const run = await readRunJson(runDir);
  const signals = await inferReportSignals(runDir, run);
  const reports: RunReportSummary[] = [];
  if (signals.designExpected) {
    reports.push(await summarizeReport(runDir, 'design', signals.designGateId));
  }
  if (signals.automationExpected) {
    reports.push(
      await summarizeReport(runDir, 'automation', signals.automationGateId),
    );
  }
  return reports;
}

export async function readRunReport(
  runDir: string,
  kind: ReportKind,
): Promise<(RunReportSummary & { markdown: string | null }) | null> {
  const summary = (await listRunReports(runDir)).find(
    (report) => report.kind === kind,
  );
  if (!summary) {
    return null;
  }
  if (!summary.available) {
    return { ...summary, markdown: null };
  }
  const file = join(runDir, 'final', REPORTS[kind].filename);
  let size: number;
  try {
    const info = await stat(file);
    if (!info.isFile()) {
      return { ...summary, markdown: null };
    }
    size = info.size;
  } catch {
    return { ...summary, markdown: null };
  }
  if (size > MAX_REPORT_BYTES) {
    throw new HttpError(
      413,
      'report_too_large',
      `report too large: ${REPORTS[kind].filename}`,
    );
  }
  try {
    return { ...summary, markdown: await readFile(file, 'utf8') };
  } catch {
    throw new HttpError(
      500,
      'report_read_failed',
      `failed to read report: ${REPORTS[kind].filename}`,
    );
  }
}
