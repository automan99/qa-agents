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

function workflowSteps(run: Record<string, unknown>): unknown[] | null {
  const plan = isDict(run['workflow_plan']) ? run['workflow_plan'] : null;
  if (!plan || !Array.isArray(plan['steps'])) {
    return null;
  }
  return plan['steps'];
}

function stepKindSignals(steps: unknown[]): Set<string> {
  const kinds = new Set<string>();
  for (const step of steps) {
    if (!isDict(step)) {
      continue;
    }
    const value = step['kind'] ?? step['dag'];
    if (typeof value === 'string') {
      kinds.add(value);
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
  const steps = workflowSteps(run);

  // Spec §2：`workflow_plan.steps` 存在且非空时它是唯一真相，legacy 的
  // dag / capability_profile / 自动化产物信号一律不参与推断与门禁选择。
  if (steps !== null && steps.length > 0) {
    const kinds = stepKindSignals(steps);
    const changeSignal = kinds.has('change');
    const automationChangeSignal = kinds.has('automation-change');
    const automationExpected =
      kinds.has('automation') || automationChangeSignal;
    return {
      designExpected:
        kinds.has('first-design') || changeSignal || !automationExpected,
      automationExpected,
      designGateId: changeSignal ? 'C-G4' : 'G5',
      automationGateId: automationChangeSignal ? 'E-C-G5' : 'E-G5',
    };
  }

  const dag = typeof run['dag'] === 'string' ? run['dag'] : '';
  const profile =
    isDict(run['capability_profile']) &&
    isDict(run['capability_profile']['automation'])
      ? run['capability_profile']['automation']
      : null;
  const automationEnabled = profile?.['enabled'] === true;
  const scope = typeof profile?.['scope'] === 'string' ? profile['scope'] : '';

  const artifacts = await automationArtifactsPresent(runDir);

  const changeSignal = dag === 'change';
  const automationChangeSignal = dag === 'automation-change';

  const automationExpected =
    (automationEnabled && scope !== 'off') ||
    artifacts.any ||
    dag === 'automation' ||
    dag === 'automation-change';

  const designExpected =
    dag === 'first-design' || dag === 'change' || !automationExpected;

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
  const file = join(runDir, 'final', REPORTS[kind].filename);
  // 只读一次，避免 stat 与 read 之间的 TOCTOU；文件在列表与读取之间消失时
  // 以 ENOENT 回落为不可用，其余读取错误才是 500。
  let content: Buffer;
  try {
    content = await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        ...summary,
        available: false,
        generatedAt: null,
        markdown: null,
      };
    }
    throw new HttpError(
      500,
      'report_read_failed',
      `failed to read report: ${REPORTS[kind].filename}`,
    );
  }
  if (content.byteLength > MAX_REPORT_BYTES) {
    throw new HttpError(
      413,
      'report_too_large',
      `report too large: ${REPORTS[kind].filename}`,
    );
  }
  return { ...summary, markdown: content.toString('utf8') };
}
