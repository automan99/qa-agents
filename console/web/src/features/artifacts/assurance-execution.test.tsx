import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { ArtifactsPanel } from './index';

const RUN = '/api/runs/P1/RUN-1';

const ARTIFACTS = [
  { key: 'preflight-report-ir.json', file: 'preflight-report-ir.json', artifactType: 'preflight_report_ir', size: 10, modifiedAt: '2026-12-05T00:00:00.000Z' },
  { key: 'execution-report-ir.json', file: 'execution-report-ir.json', artifactType: 'execution_report_ir', size: 10, modifiedAt: '2026-12-05T00:00:00.000Z' },
  { key: 'flake-report-ir.json', file: 'flake-report-ir.json', artifactType: 'flake_report_ir', size: 10, modifiedAt: '2026-12-05T00:00:00.000Z' },
  { key: 'automation-review-report.json', file: 'automation-review-report.json', artifactType: 'automation_review_report', size: 10, modifiedAt: '2026-12-05T00:00:00.000Z' },
  { key: 'automation-change-set.json', file: 'automation-change-set.json', artifactType: 'automation_change_set', size: 10, modifiedAt: '2026-12-05T00:00:00.000Z' },
];

const DATA: Record<string, unknown> = {
  'preflight-report-ir.json': {
    artifact_type: 'preflight_report_ir',
    provider: 'pytest-local',
    provider_version: '1.0.0',
    status: 'fail',
    checks: [{ check: 'pytest_available', status: 'fail', detail: 'no pytest' }],
    blocking: ['pytest_not_available'],
    env_fingerprint: null,
  },
  'execution-report-ir.json': {
    artifact_type: 'execution_report_ir',
    runs: [
      {
        run_id: 'RUN-1',
        adapter: 'mock-pytest',
        adapter_version: '1.0.0',
        engine: 'pytest',
        engine_version: null,
        env_fingerprint: null,
        code_manifest_hash: 'sha256:abc',
        started_at: '2026-12-05T00:00:00.000Z',
        finished_at: '2026-12-05T00:00:01.000Z',
        results: [
          {
            case_id: 'TC-1',
            code_artifact: 'tests/order/test_tc_1.py',
            status: 'passed',
            duration_ms: 1,
            failure_category: null,
            skip_reason: null,
            message: null,
            evidence: [],
          },
        ],
        artifacts: [],
        metadata: { mock: true },
      },
    ],
  },
  'flake-report-ir.json': {
    artifact_type: 'flake_report_ir',
    cases: [
      {
        case_id: 'TC-1',
        risk: 'high',
        attempts: 2,
        pass_rate: 0.5,
        statuses: ['passed', 'failed'],
        flaky: true,
        last_status: 'failed',
      },
    ],
    summary: { total: 1, flaky: 1, high_risk_flaky: 1, quarantined: 1 },
  },
  'automation-review-report.json': {
    artifact_type: 'automation_review_report',
    reviewer_role: 'independent-reviewer',
    verdict: 'pass',
    input_manifest_hash: 'sha256:abc',
    findings: [],
    target_artifacts: ['tests/order/test_tc_1.py'],
    checked_at: '2026-12-05T00:00:00.000Z',
  },
  'automation-change-set.json': {
    artifact_type: 'automation_change_set',
    cases: { added: [], removed: [], changed: ['TC-1'], unchanged: [] },
    code: {
      affected: ['tests/order/test_tc_1.py'],
      removed: [],
      unaffected: [],
    },
    warnings: [],
    summary: {
      added: 0,
      removed: 0,
      changed: 1,
      unchanged: 0,
      affected_code: 1,
      removed_code: 0,
      unaffected_code: 0,
    },
  },
};

function install() {
  server.use(
    http.get(`${RUN}/artifacts`, () => HttpResponse.json({ items: ARTIFACTS })),
  );
  for (const [file, data] of Object.entries(DATA)) {
    server.use(
      http.get(`${RUN}/artifacts/${file}`, () =>
        HttpResponse.json({
          key: file,
          artifactType: (data as Record<string, unknown>).artifact_type,
          data,
        }),
      ),
    );
  }
}

describe('automation execution and review views', () => {
  it('lists all five new artifact kinds in the rail', async () => {
    install();
    renderWithProviders(<ArtifactsPanel projectId="P1" runId="RUN-1" />);

    for (const label of [
      '执行预检',
      '执行结果',
      'Flake 分析',
      '自动化评审',
      '自动化变更',
    ]) {
      expect(await screen.findByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByText('暂不支持人话视图')).not.toBeInTheDocument();
  });
});
