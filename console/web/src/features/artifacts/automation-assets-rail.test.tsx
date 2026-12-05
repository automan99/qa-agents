import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { ArtifactsPanel } from './index';

const RUN = '/api/runs/P1/RUN-1';

const ARTIFACTS = [
  { key: 'automation-design-ir.json', file: 'automation-design-ir.json', artifactType: 'automation_design_ir', size: 10, modifiedAt: '2026-12-05T00:00:00.000Z' },
  { key: 'automation-plan-ir.json', file: 'automation-plan-ir.json', artifactType: 'automation_plan_ir', size: 10, modifiedAt: '2026-12-05T00:00:00.000Z' },
  { key: 'automation-plan-incremental-ir.json', file: 'automation-plan-incremental-ir.json', artifactType: 'automation_plan_incremental_ir', size: 10, modifiedAt: '2026-12-05T00:00:00.000Z' },
  { key: 'code-manifest.json', file: 'code-manifest.json', artifactType: 'code_manifest', size: 10, modifiedAt: '2026-12-05T00:00:00.000Z' },
  { key: 'environment-profile-ir.json', file: 'environment-profile-ir.json', artifactType: 'environment_profile_ir', size: 10, modifiedAt: '2026-12-05T00:00:00.000Z' },
  { key: 'automation-coverage-ir.json', file: 'automation-coverage-ir.json', artifactType: 'automation_coverage_ir', size: 10, modifiedAt: '2026-12-05T00:00:00.000Z' },
];

const DATA: Record<string, unknown> = {
  'automation-design-ir.json': {
    artifact_type: 'automation_design_ir',
    capabilities: [],
    bindings: [],
    case_dispositions: [],
    unresolved: [],
  },
  'automation-plan-ir.json': {
    artifact_type: 'automation_plan_ir',
    code_root: 'workspace/code',
    items: [],
    shards: [],
  },
  'automation-plan-incremental-ir.json': {
    artifact_type: 'automation_plan_incremental_ir',
    affected_case_ids: [],
    items: [],
    preserved: [],
    removed_code: [],
    summary: { affected_cases: 0, preserved_cases: 0, removed_code: 0, affected_code: 0 },
  },
  'code-manifest.json': {
    artifact_type: 'code_manifest',
    code_root: 'workspace/code',
    artifacts: [],
  },
  'environment-profile-ir.json': {
    artifact_type: 'environment_profile_ir',
    env_fingerprint: 'sha256:abc',
    env_types: ['default'],
    default_env_type: 'default',
    testbeds: [],
    executors: [],
    mcp_endpoints: [],
    redaction: { mode: 'secrets' },
  },
  'automation-coverage-ir.json': {
    artifact_type: 'automation_coverage_ir',
    obligations: [],
    summary: {
      total: 0,
      designed: 0,
      automated: 0,
      verified: 0,
      by_risk: {
        CRITICAL: { total: 0, verified: 0 },
        HIGH: { total: 0, verified: 0 },
        MEDIUM: { total: 0, verified: 0 },
        LOW: { total: 0, verified: 0 },
      },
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

describe('automation asset views', () => {
  it('lists design, plan, incremental, manifest, environment, and coverage rails', async () => {
    install();
    renderWithProviders(<ArtifactsPanel projectId="P1" runId="RUN-1" />);

    for (const label of [
      '自动化设计',
      '自动化规划',
      '增量计划',
      '代码清单',
      '环境 profile',
      '三层覆盖',
    ]) {
      expect(await screen.findByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByText('暂不支持人话视图')).not.toBeInTheDocument();
  });
});
