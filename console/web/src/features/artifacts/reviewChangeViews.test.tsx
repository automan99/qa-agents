import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { AutomationChangeView } from './AutomationChangeView';
import { AutomationReviewView } from './AutomationReviewView';

const RUN = '/api/runs/P1/RUN-1';
const REVIEW_FILE = 'automation-review-report.json';
const CHANGE_FILE = 'automation-change-set.json';
const INCREMENTAL_FILE = 'automation-plan-incremental-ir.json';

const HASH_A = `sha256:${'a'.repeat(64)}`;
const HASH_B = `sha256:${'b'.repeat(64)}`;
const HASH_D = `sha256:${'d'.repeat(64)}`;

const REVIEW_PASS = {
  artifact_type: 'automation_review_report',
  reviewer_role: 'independent-reviewer',
  verdict: 'pass',
  input_manifest_hash: HASH_D,
  findings: [
    {
      code: 'ISOLATION_OK',
      severity: 'info',
      message: 'Each test declares a unique data prefix and cleanup',
      case_id: 'TC-REVIEW-001',
      evidence: ['tests/order/test_tc_review_001.py:12'],
    },
    {
      code: 'MISSING_CLEANUP',
      severity: 'blocker',
      message: 'No cleanup after create',
      case_id: 'TC-REVIEW-002',
      evidence: [],
    },
  ],
  target_artifacts: [
    'tests/order/test_tc_review_001.py',
    'tests/order/test_tc_review_002.py',
  ],
  checked_at: '2026-12-05T10:00:00Z',
};

const CHANGE_SET = {
  artifact_type: 'automation_change_set',
  cases: {
    added: ['TC-NEW-1', 'TC-NEW-2'],
    removed: ['TC-OLD-1'],
    changed: ['TC-CHG-1', 'TC-CHG-2', 'TC-CHG-3'],
    unchanged: ['TC-KEEP-1', 'TC-KEEP-2', 'TC-KEEP-3', 'TC-KEEP-4'],
  },
  code: {
    affected: [
      'tests/order/test_tc_new_1.py',
      'tests/order/test_tc_chg_1.py',
    ],
    removed: ['tests/order/test_tc_old_1.py'],
    unaffected: [
      {
        path: 'tests/order/test_tc_keep_1.py',
        content_hash: HASH_A,
        baseline_content_hash: HASH_B,
      },
    ],
  },
  warnings: ['baseline directory missing shard manifest'],
  summary: {
    added: 2,
    removed: 1,
    changed: 3,
    unchanged: 4,
    affected_code: 5,
    removed_code: 1,
    unaffected_code: 6,
  },
};

const INCREMENTAL_PLAN = {
  artifact_type: 'automation_plan_incremental_ir',
  affected_case_ids: ['TC-NEW-1', 'TC-CHG-1'],
  summary: {
    affected_cases: 2,
    preserved_cases: 4,
    removed_code: 1,
    affected_code: 3,
  },
};

function artifactHandler(file: string, data: unknown) {
  return http.get(`${RUN}/artifacts/${file}`, () =>
    HttpResponse.json({
      key: file,
      artifactType: (data as Record<string, unknown>).artifact_type,
      data,
    }),
  );
}

function notFoundHandler(file: string) {
  return http.get(`${RUN}/artifacts/${file}`, () =>
    HttpResponse.json(
      {
        error: 'artifact_not_found',
        message: `artifact not found: ${file}`,
      },
      { status: 404 },
    ),
  );
}

function installChangeSet(incremental: boolean) {
  server.use(
    artifactHandler(CHANGE_FILE, CHANGE_SET),
    incremental
      ? artifactHandler(INCREMENTAL_FILE, INCREMENTAL_PLAN)
      : notFoundHandler(INCREMENTAL_FILE),
  );
}

function expectTile(label: string, value: string) {
  const tile = screen.getByText(label).closest('div');
  expect(tile).not.toBeNull();
  expect(within(tile as HTMLElement).getByText(value)).toBeInTheDocument();
}

describe('AutomationReviewView', () => {
  it('renders reviewer role, verdict, findings, and target artifacts', async () => {
    server.use(artifactHandler(REVIEW_FILE, REVIEW_PASS));

    renderWithProviders(
      <AutomationReviewView projectId="P1" runId="RUN-1" />,
    );

    expect(
      await screen.findByText('independent-reviewer'),
    ).toBeInTheDocument();
    expect(screen.getByText('pass')).toBeInTheDocument();
    expect(screen.getByText(HASH_D)).toBeInTheDocument();
    expect(screen.getByText('2026-12-05T10:00:00Z')).toBeInTheDocument();

    expect(screen.getByText('MISSING_CLEANUP')).toBeInTheDocument();
    expect(screen.getByText('blocker')).toBeInTheDocument();
    expect(screen.getByText('TC-REVIEW-002')).toBeInTheDocument();
    expect(screen.getByText('No cleanup after create')).toBeInTheDocument();
    expect(
      screen.getByText('tests/order/test_tc_review_001.py:12'),
    ).toBeInTheDocument();

    expect(
      screen.getByText('tests/order/test_tc_review_002.py'),
    ).toBeInTheDocument();
  });

  it('shows the warning banner when the verdict is fail', async () => {
    server.use(
      artifactHandler(REVIEW_FILE, { ...REVIEW_PASS, verdict: 'fail' }),
    );

    renderWithProviders(
      <AutomationReviewView projectId="P1" runId="RUN-1" />,
    );

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('评审未通过');
    expect(screen.getByText('fail')).toBeInTheDocument();
  });

  it('shows an empty state when the review report is missing', async () => {
    server.use(notFoundHandler(REVIEW_FILE));

    renderWithProviders(
      <AutomationReviewView projectId="P1" runId="RUN-1" />,
    );

    expect(
      await screen.findByText('该运行还没有自动化评审报告'),
    ).toBeInTheDocument();
    expect(screen.queryByText('出错了')).not.toBeInTheDocument();
  });
});

describe('AutomationChangeView', () => {
  it('renders summary counts, case lists, code changes, and hashes', async () => {
    installChangeSet(true);

    renderWithProviders(
      <AutomationChangeView projectId="P1" runId="RUN-1" />,
    );

    expect(await screen.findByText('变更汇总')).toBeInTheDocument();
    expectTile('新增用例数', '2');
    expectTile('移除用例数', '1');
    expectTile('变更用例数', '3');
    expectTile('未变用例数', '4');
    expectTile('受影响代码数', '5');
    expectTile('移除代码数', '1');
    expectTile('未受影响代码数', '6');

    expect(screen.getAllByText('TC-NEW-1').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('TC-NEW-2')).toBeInTheDocument();
    expect(screen.getByText('TC-OLD-1')).toBeInTheDocument();
    expect(screen.getAllByText('TC-CHG-1').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('TC-KEEP-1')).toBeInTheDocument();

    expect(
      screen.getByText('tests/order/test_tc_new_1.py'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('tests/order/test_tc_old_1.py'),
    ).toBeInTheDocument();
    expect(screen.getByText(HASH_A)).toBeInTheDocument();
    expect(screen.getByText(HASH_B)).toBeInTheDocument();

    expect(
      screen.getByText('baseline directory missing shard manifest'),
    ).toBeInTheDocument();
  });

  it('renders the incremental plan section when present', async () => {
    installChangeSet(true);

    renderWithProviders(
      <AutomationChangeView projectId="P1" runId="RUN-1" />,
    );

    expect(await screen.findByText('增量计划')).toBeInTheDocument();
    expectTile('受影响用例', '2');
    expectTile('保留用例', '4');
    expectTile('移除代码', '1');
    expectTile('受影响代码', '3');

    const section = screen.getByText('增量计划').closest('section');
    expect(section).not.toBeNull();
    const scoped = within(section as HTMLElement);
    expect(scoped.getByText('TC-NEW-1')).toBeInTheDocument();
    expect(scoped.getByText('TC-CHG-1')).toBeInTheDocument();
  });

  it('omits the incremental section when the plan is missing', async () => {
    installChangeSet(false);

    renderWithProviders(
      <AutomationChangeView projectId="P1" runId="RUN-1" />,
    );

    expect(await screen.findByText('变更汇总')).toBeInTheDocument();
    expect(screen.queryByText('增量计划')).not.toBeInTheDocument();
    expect(screen.getByText('TC-NEW-2')).toBeInTheDocument();
    expect(screen.queryByText('出错了')).not.toBeInTheDocument();
  });

  it('shows an empty state when the change set is missing', async () => {
    server.use(notFoundHandler(CHANGE_FILE));

    renderWithProviders(
      <AutomationChangeView projectId="P1" runId="RUN-1" />,
    );

    expect(
      await screen.findByText('该运行还没有自动化变更集'),
    ).toBeInTheDocument();
    expect(screen.queryByText('出错了')).not.toBeInTheDocument();
  });
});

describe('automation review and change views are read-only', () => {
  it('renders no mutation controls', async () => {
    server.use(
      artifactHandler(REVIEW_FILE, REVIEW_PASS),
      artifactHandler(CHANGE_FILE, CHANGE_SET),
      artifactHandler(INCREMENTAL_FILE, INCREMENTAL_PLAN),
    );

    const review = renderWithProviders(
      <AutomationReviewView projectId="P1" runId="RUN-1" />,
    );
    await screen.findByText('independent-reviewer');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    review.unmount();

    renderWithProviders(
      <AutomationChangeView projectId="P1" runId="RUN-1" />,
    );
    await screen.findByText('变更汇总');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
  });
});
