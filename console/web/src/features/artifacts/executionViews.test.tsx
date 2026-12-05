import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { ExecutionReportView } from './ExecutionReportView';
import { PreflightReportView } from './PreflightReportView';
import { FlakeReportView } from './FlakeReportView';

const RUN = '/api/runs/P1/RUN-1';

function artifactHandler(file: string, data: unknown) {
  return http.get(`${RUN}/artifacts/${file}`, () =>
    HttpResponse.json({
      key: file,
      artifactType: (data as Record<string, unknown>).artifact_type,
      data,
    }),
  );
}

function missingHandler(file: string) {
  return http.get(`${RUN}/artifacts/${file}`, () =>
    HttpResponse.json(
      { error: 'artifact_not_found', message: `artifact not found: ${file}` },
      { status: 404 },
    ),
  );
}

const RUN_ONE = {
  run_id: 'RUN-EXEC-1',
  adapter: 'mock-pytest',
  adapter_version: '1.2.0',
  engine: 'pytest',
  engine_version: '8.2.0',
  env_fingerprint: 'sha256:env123',
  code_manifest_hash: 'sha256:manifest123',
  started_at: '2026-12-05T00:00:00.000Z',
  finished_at: '2026-12-05T00:00:10.000Z',
  results: [
    {
      case_id: 'TC-1',
      code_artifact: 'tests/test_order.py::test_ok',
      status: 'passed',
      duration_ms: 120,
      failure_category: null,
      skip_reason: null,
      message: null,
      evidence: [{ kind: 'log', path: 'logs/TC-1.log', hash: null }],
      retry_of: null,
    },
    {
      case_id: 'TC-2',
      code_artifact: 'tests/test_order.py::test_fail',
      status: 'failed',
      duration_ms: 340,
      failure_category: 'sut_bug',
      skip_reason: null,
      message: 'assert 200 == 500',
      evidence: [],
      retry_of: null,
    },
  ],
  artifacts: [
    { kind: 'junit', path: 'reports/junit.xml', hash: 'sha256:abc' },
  ],
  metadata: {},
};

const EXECUTION_REPORT = {
  artifact_type: 'execution_report_ir',
  runs: [RUN_ONE],
  warnings: [],
};

const MULTI_RUN_REPORT = {
  artifact_type: 'execution_report_ir',
  runs: [
    RUN_ONE,
    {
      ...RUN_ONE,
      run_id: 'RUN-EXEC-2',
      started_at: '2026-12-05T01:00:00.000Z',
      finished_at: '2026-12-05T01:00:05.000Z',
      results: [
        {
          case_id: 'TC-3',
          code_artifact: 'tests/test_order.py::test_skip',
          status: 'skipped',
          duration_ms: 0,
          failure_category: null,
          skip_reason: 'missing fixture',
          message: null,
          evidence: [],
          retry_of: null,
        },
      ],
    },
  ],
  warnings: [],
};

const PREFLIGHT_FAIL = {
  artifact_type: 'preflight_report_ir',
  status: 'fail',
  quality_status: 'failed',
  provider: 'pytest-local',
  provider_version: '0.4.0',
  env_fingerprint: 'sha256:preflightenv',
  checks: [
    { check: 'env_python', status: 'pass', detail: 'python 3.12.4' },
    { check: 'sut_reachable', status: 'fail', detail: 'connection refused' },
  ],
  blocking: ['sut_unreachable', 'missing_fixture'],
};

const FLAKE_REPORT = {
  artifact_type: 'flake_report_ir',
  cases: [
    {
      case_id: 'TC-9',
      code_manifest_hash: 'sha256:manifest123',
      env_fingerprint: 'sha256:env123',
      attempts: 4,
      statuses: ['passed', 'failed'],
      passed_count: 3,
      failed_count: 1,
      error_count: 0,
      skipped_count: 0,
      blocked_count: 0,
      flaky: true,
      pass_rate: 0.75,
      last_status: 'failed',
      risk: 'high',
    },
    {
      case_id: 'TC-1',
      code_manifest_hash: 'sha256:manifest123',
      env_fingerprint: 'sha256:env123',
      attempts: 3,
      statuses: ['passed'],
      passed_count: 3,
      failed_count: 0,
      error_count: 0,
      skipped_count: 0,
      blocked_count: 0,
      flaky: false,
      pass_rate: 1,
      last_status: 'passed',
      risk: 'low',
    },
  ],
  summary: { total: 2, flaky: 1, high_risk_flaky: 1, quarantined: 1 },
};

function installAllArtifacts() {
  server.use(
    artifactHandler('execution-report-ir.json', EXECUTION_REPORT),
    artifactHandler('preflight-report-ir.json', PREFLIGHT_FAIL),
    artifactHandler('flake-report-ir.json', FLAKE_REPORT),
  );
}

describe('ExecutionReportView', () => {
  it('renders provider, run header, result statuses, and evidence', async () => {
    server.use(artifactHandler('execution-report-ir.json', EXECUTION_REPORT));

    renderWithProviders(
      <ExecutionReportView projectId="P1" runId="RUN-1" />,
    );

    expect(await screen.findByText('mock-pytest')).toBeInTheDocument();
    expect(screen.getByText('RUN-EXEC-1')).toBeInTheDocument();
    expect(screen.getByText('8.2.0')).toBeInTheDocument();

    const passedRow = screen.getByText('TC-1').closest('tr');
    expect(passedRow).not.toBeNull();
    expect(
      within(passedRow as HTMLElement).getByText('passed'),
    ).toBeInTheDocument();
    expect(
      within(passedRow as HTMLElement).getByText(
        'tests/test_order.py::test_ok',
      ),
    ).toBeInTheDocument();

    const failedRow = screen.getByText('TC-2').closest('tr');
    expect(failedRow).not.toBeNull();
    expect(
      within(failedRow as HTMLElement).getByText('failed'),
    ).toBeInTheDocument();
    expect(
      within(failedRow as HTMLElement).getByText('sut_bug'),
    ).toBeInTheDocument();
    expect(
      within(failedRow as HTMLElement).getByText('340 ms'),
    ).toBeInTheDocument();
    expect(
      within(failedRow as HTMLElement).getByText('assert 200 == 500'),
    ).toBeInTheDocument();

    expect(screen.getByText('logs/TC-1.log')).toBeInTheDocument();
    expect(screen.getByText('reports/junit.xml')).toBeInTheDocument();
    expect(screen.getByText('sha256:abc')).toBeInTheDocument();

    const totalTile = screen.getByText('结果总数').closest('div');
    expect(totalTile).not.toBeNull();
    expect(
      within(totalTile as HTMLElement).getByText('2'),
    ).toBeInTheDocument();
  });

  it('renders a separate section for each run', async () => {
    server.use(artifactHandler('execution-report-ir.json', MULTI_RUN_REPORT));

    renderWithProviders(
      <ExecutionReportView projectId="P1" runId="RUN-1" />,
    );

    expect(await screen.findByText('RUN-EXEC-1')).toBeInTheDocument();
    expect(screen.getByText('RUN-EXEC-2')).toBeInTheDocument();
    expect(screen.getByText('TC-3')).toBeInTheDocument();
    expect(screen.getByText('missing fixture')).toBeInTheDocument();
  });
});

describe('PreflightReportView', () => {
  it('renders checks and blocking codes, and warns when preflight fails', async () => {
    server.use(artifactHandler('preflight-report-ir.json', PREFLIGHT_FAIL));

    renderWithProviders(
      <PreflightReportView projectId="P1" runId="RUN-1" />,
    );

    expect(await screen.findByText('pytest-local')).toBeInTheDocument();
    expect(screen.getByText('env_python')).toBeInTheDocument();
    expect(screen.getByText('python 3.12.4')).toBeInTheDocument();
    expect(screen.getByText('sut_reachable')).toBeInTheDocument();
    expect(screen.getByText('connection refused')).toBeInTheDocument();
    expect(screen.getByText('sut_unreachable')).toBeInTheDocument();
    expect(screen.getByText('missing_fixture')).toBeInTheDocument();
    expect(screen.getByText('预检未通过')).toBeInTheDocument();
  });
});

describe('FlakeReportView', () => {
  it('renders summary counts and highlights a high-risk flaky case', async () => {
    server.use(artifactHandler('flake-report-ir.json', FLAKE_REPORT));

    renderWithProviders(<FlakeReportView projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('TC-9')).toBeInTheDocument();

    const totalTile = screen.getByText('总数').closest('div');
    expect(totalTile).not.toBeNull();
    expect(
      within(totalTile as HTMLElement).getByText('2'),
    ).toBeInTheDocument();

    const highRiskTile = screen.getByText('高风险 Flaky').closest('div');
    expect(highRiskTile).not.toBeNull();
    expect(
      within(highRiskTile as HTMLElement).getByText('1'),
    ).toBeInTheDocument();

    const row = screen.getByText('TC-9').closest('tr');
    expect(row).not.toBeNull();
    expect(row).toHaveAttribute('data-high-risk-flaky', 'true');
    expect(
      within(row as HTMLElement).getByText('高风险'),
    ).toBeInTheDocument();
    expect(
      within(row as HTMLElement).getByText('75%'),
    ).toBeInTheDocument();
    expect(
      within(row as HTMLElement).getByText('Flaky'),
    ).toBeInTheDocument();
  });
});

describe('execution report views error handling', () => {
  it('renders an empty state instead of crashing when an artifact is missing', async () => {
    server.use(
      missingHandler('execution-report-ir.json'),
      missingHandler('preflight-report-ir.json'),
      missingHandler('flake-report-ir.json'),
    );

    renderWithProviders(
      <>
        <ExecutionReportView projectId="P1" runId="RUN-1" />
        <PreflightReportView projectId="P1" runId="RUN-1" />
        <FlakeReportView projectId="P1" runId="RUN-1" />
      </>,
    );

    expect(
      await screen.findByText('该运行还没有执行报告'),
    ).toBeInTheDocument();
    expect(screen.getByText('该运行还没有预检报告')).toBeInTheDocument();
    expect(screen.getByText('该运行还没有 flake 报告')).toBeInTheDocument();
  });

  it('renders no mutation controls', async () => {
    installAllArtifacts();

    renderWithProviders(
      <>
        <ExecutionReportView projectId="P1" runId="RUN-1" />
        <PreflightReportView projectId="P1" runId="RUN-1" />
        <FlakeReportView projectId="P1" runId="RUN-1" />
      </>,
    );

    await screen.findByText('mock-pytest');
    await screen.findByText('pytest-local');
    await screen.findByText('TC-9');

    expect(screen.queryByRole('button')).toBeNull();
  });
});
