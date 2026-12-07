import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { ArtifactsPanel } from './index';

const RUN = '/api/runs/P1/RUN-1';

const ARTIFACTS = [
  {
    key: 'workflow-plan-ir.json',
    file: 'workflow-plan-ir.json',
    artifactType: 'workflow_plan_ir',
    size: 120,
    modifiedAt: '2026-12-05T00:00:00.000Z',
  },
  {
    key: 'import-report-ir.json',
    file: 'import-report-ir.json',
    artifactType: 'import_report_ir',
    size: 140,
    modifiedAt: '2026-12-05T00:00:00.000Z',
  },
  {
    key: 'legacy-mapping-ir.json',
    file: 'legacy-mapping-ir.json',
    artifactType: 'legacy_mapping_ir',
    size: 90,
    modifiedAt: '2026-12-05T00:00:00.000Z',
  },
];

const WORKFLOW_PLAN = {
  artifact_type: 'workflow_plan_ir',
  plan_id: 'PLAN-1',
  intent: 'first-design',
  detected: {
    baseline: null,
    doc_changes: ['docs/requirements.md', 'docs/api.md'],
    automation_profile: 'auto',
    existing_run: null,
  },
  steps: [
    {
      step_id: 'S1',
      kind: 'first-design',
      dag: 'first-design',
      enabled: true,
      reason: '没有基线，先做全新测试设计',
      status: 'completed',
    },
    {
      step_id: 'S2',
      kind: 'automation',
      dag: 'automation',
      enabled: false,
      reason: '自动化未开启',
      status: 'pending',
    },
  ],
  confirmation: { required: true, decision_id: null },
  current_step: 'S2',
  reason: '等待用户确认自动化步骤',
};

const IMPORT_REPORT = {
  artifact_type: 'import_report_ir',
  import_id: 'IMP-1',
  source_format: 'case-yaml-v2',
  source_root: 'cases/order',
  profile: 'legacy-yaml',
  publish_eligible: false,
  summary: {
    total: 42,
    mapped: 42,
    defaulted: 12,
    unresolved: 8,
    ambiguous: 2,
    skipped: 0,
  },
  unresolved: [
    { case_id: 'TC-9', field: 'test_point_ids', reason: 'not_in_source' },
    { case_id: null, field: 'requirement_ids', reason: 'file_missing' },
  ],
  legacy_mapping: {
    status: 'partial',
    mapping_file: 'legacy-map.json',
    mapping_hash: 'sha256:abc',
    applied_at: '2026-12-05T00:00:00.000Z',
  },
  files: [
    {
      source_path: 'cases/order/TC-1.yaml',
      case_id: 'TC-1',
      status: 'mapped',
      unresolved_fields: [],
    },
    {
      source_path: 'cases/order/TC-9.yaml',
      case_id: 'TC-9',
      status: 'unresolved',
      unresolved_fields: ['test_point_ids'],
    },
  ],
};

const LEGACY_MAPPING = {
  artifact_type: 'legacy_mapping_ir',
  mapping_id: 'LM-1',
  applied: true,
  summary: { total_cases: 1, mapped: 1, partial: 0, unknown: 0 },
  cases: [
    {
      case_id: 'TC-1',
      applied_fields: ['test_point_ids'],
      skipped_fields: ['owner'],
      remaining_unresolved: ['priority'],
    },
  ],
  publish_eligible: true,
};

function installArtifactList() {
  server.use(
    http.get(`${RUN}/artifacts`, () => HttpResponse.json({ items: ARTIFACTS })),
  );
}

function artifactHandler(file: string, data: unknown) {
  return http.get(`${RUN}/artifacts/${file}`, () =>
    HttpResponse.json({
      key: file,
      artifactType: (data as Record<string, unknown>).artifact_type,
      data,
    }),
  );
}

function installAllArtifacts() {
  installArtifactList();
  server.use(
    artifactHandler('workflow-plan-ir.json', WORKFLOW_PLAN),
    artifactHandler('import-report-ir.json', IMPORT_REPORT),
    artifactHandler('legacy-mapping-ir.json', LEGACY_MAPPING),
  );
}

describe('automation assurance views', () => {
  it('lists the three new artifact kinds in the type rail', async () => {
    installAllArtifacts();

    renderWithProviders(<ArtifactsPanel projectId="P1" runId="RUN-1" />);

    expect(
      await screen.findByRole('button', { name: '运行计划' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '用例导入' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Legacy 映射' }),
    ).toBeInTheDocument();
  });

  it('renders the workflow plan intent, steps, and confirmation state', async () => {
    installAllArtifacts();

    renderWithProviders(
      <ArtifactsPanel
        projectId="P1"
        runId="RUN-1"
        initialType="workflow_plan"
      />,
    );

    expect(await screen.findByText('PLAN-1')).toBeInTheDocument();
    expect(screen.getAllByText('first-design').length).toBeGreaterThanOrEqual(
      1,
    );
    expect(screen.getByText('automation')).toBeInTheDocument();
    expect(screen.getByText('需要确认')).toBeInTheDocument();

    // Steps table renders ids, statuses, and reasons.
    expect(screen.getByText('S1')).toBeInTheDocument();
    expect(screen.getAllByText('S2').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('completed')).toBeInTheDocument();
    expect(screen.getByText('等待用户确认自动化步骤')).toBeInTheDocument();
    // Disabled step is shown as such.
    expect(screen.getByText('停用')).toBeInTheDocument();
  });

  it('renders the import report summary, publish state, and unresolved entries', async () => {
    installAllArtifacts();

    renderWithProviders(
      <ArtifactsPanel
        projectId="P1"
        runId="RUN-1"
        initialType="import_report"
      />,
    );

    expect(await screen.findByText('IMP-1')).toBeInTheDocument();
    expect(screen.getByText('不可发布')).toBeInTheDocument();

    const totalTile = screen.getByText('总数').closest('div');
    expect(totalTile).not.toBeNull();
    expect(within(totalTile as HTMLElement).getByText('42')).toBeInTheDocument();

    const skippedTile = screen.getByText('已跳过').closest('div');
    expect(skippedTile).not.toBeNull();
    expect(
      within(skippedTile as HTMLElement).getByText('0'),
    ).toBeInTheDocument();

    // Unresolved entries carry case id, field, and reason.
    expect(screen.getByText('not_in_source')).toBeInTheDocument();
    expect(screen.getByText('file_missing')).toBeInTheDocument();
  });

  it('renders the legacy mapping summary and applied fields', async () => {
    installAllArtifacts();

    renderWithProviders(
      <ArtifactsPanel
        projectId="P1"
        runId="RUN-1"
        initialType="legacy_mapping"
      />,
    );

    expect(await screen.findByText('LM-1')).toBeInTheDocument();
    expect(screen.getByText('已应用')).toBeInTheDocument();
    expect(screen.getByText('可发布')).toBeInTheDocument();

    expect(screen.getByText('用例总数')).toBeInTheDocument();
    expect(screen.getByText('已映射')).toBeInTheDocument();
    expect(screen.getByText('test_point_ids')).toBeInTheDocument();
    expect(screen.getByText('owner')).toBeInTheDocument();
    expect(screen.getByText('priority')).toBeInTheDocument();
  });

  it('renders an empty state when the import report is missing', async () => {
    installArtifactList();
    server.use(
      http.get(`${RUN}/artifacts/import-report-ir.json`, () =>
        HttpResponse.json(
          {
            error: 'artifact_not_found',
            message: 'artifact not found: import-report-ir.json',
          },
          { status: 404 },
        ),
      ),
    );

    renderWithProviders(
      <ArtifactsPanel
        projectId="P1"
        runId="RUN-1"
        initialType="import_report"
      />,
    );

    expect(
      await screen.findByText('该运行还没有导入报告'),
    ).toBeInTheDocument();
  });
});
