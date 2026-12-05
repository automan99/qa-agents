import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import type {
  ReviewMark,
  ReviewSummary,
  ReviewView,
  RunStatus,
  TestCaseView,
} from '../../api/types';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunDetailPage } from './RunDetailPage';
import { RunReviewView } from './RunReviewView';

function testCase(
  caseId: string,
  title: string,
  module = 'S1 登录',
): TestCaseView {
  return {
    caseId,
    title,
    module,
    priority: 'P0',
    testType: 'functional',
    designMethod: 'equivalence',
    preconditions: ['用户已注册'],
    testData: [],
    steps: ['输入账号密码', '点击登录'],
    expectedResults: ['返回会话'],
    coverageDimensions: ['happy_path'],
    interfaceRefs: [],
    requirementIds: ['REQ-1'],
    testPointIds: ['TP-1'],
    riskLevel: 'HIGH',
    version: 1,
    changeStatus: 'modified',
    status: 'active',
  };
}

function mark(itemId: string, overrides: Partial<ReviewMark> = {}): ReviewMark {
  return {
    item_id: itemId,
    artifact: 'test-case-ir.json',
    item_kind: 'test_case',
    verdict: 'problem',
    note: '步骤不清',
    suggestion: null,
    content_hash: 'sha256:item',
    created_at: '2026-12-05T10:20:00Z',
    created_by: 'local:console',
    carried_from: null,
    ...overrides,
  };
}

function review(overrides: Partial<ReviewView> = {}): ReviewView {
  return {
    schema_version: '1.0',
    review_id: 'REV-cases-20261205T101500Z-1a2b',
    run_id: 'RUN-1',
    project_id: 'P1',
    dag: 'first-design',
    stage: 'cases',
    phase: 'A8',
    round: 1,
    previous_review_id: null,
    status: 'open',
    targets: [
      {
        artifact: 'test-case-ir.json',
        path: 'artifacts/test-case-ir.json',
        item_kind: 'test_case',
        content_hash: 'sha256:abcdef0123456789',
        item_count: 2,
      },
    ],
    item_hashes: { 'TC-001': 'sha256:1', 'TC-002': 'sha256:2' },
    marks: [],
    changed_items: [],
    created_at: '2026-12-05T10:15:00Z',
    created_by: 'local:session',
    submitted_at: null,
    submitted_by: null,
    approved_at: null,
    approved_by: null,
    cancelled_at: null,
    cancel_reason: null,
    stale: false,
    active: true,
    ...overrides,
  };
}

function testCasesHandler(items: TestCaseView[]) {
  return http.get('/api/runs/P1/RUN-1/views/test-cases', () =>
    HttpResponse.json({ kind: 'test_cases', items }),
  );
}

function reviewsHandler(getReview: () => ReviewView) {
  return http.get('/api/runs/P1/RUN-1/reviews', () =>
    HttpResponse.json({ items: [getReview()], errors: [] }),
  );
}

function renderReview() {
  return renderWithProviders(
    <RunReviewView projectId="P1" runId="RUN-1" />,
    { route: '/runs/P1/RUN-1/review' },
  );
}

describe('RunReviewView', () => {
  it('renders test cases, requires a note, and posts a problem mark', async () => {
    let posted: unknown = null;
    let current = review();
    server.use(
      reviewsHandler(() => current),
      testCasesHandler([testCase('TC-001', '登录成功返回会话')]),
      http.post(
        '/api/runs/P1/RUN-1/reviews/REV-cases-20261205T101500Z-1a2b/marks',
        async ({ request }) => {
          posted = await request.json();
          current = review({ marks: [mark('TC-001')] });
          return HttpResponse.json(current);
        },
      ),
    );

    renderReview();

    expect(await screen.findByText('TC-001')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('TC-001 有问题'));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('请填写说明');
    expect(posted).toBeNull();

    fireEvent.change(screen.getByLabelText('说明'), {
      target: { value: '步骤不清' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(posted).toEqual({ item_id: 'TC-001', note: '步骤不清' });
    });
    expect(await screen.findByText('已标 1 条问题')).toBeInTheDocument();
  });

  it('confirms zero problems before approving', async () => {
    let submitted = false;
    let current = review();
    server.use(
      reviewsHandler(() => current),
      testCasesHandler([testCase('TC-001', '登录成功返回会话')]),
      http.post(
        '/api/runs/P1/RUN-1/reviews/REV-cases-20261205T101500Z-1a2b/submit',
        () => {
          submitted = true;
          current = review({
            status: 'approved',
            approved_at: '2026-12-05T10:30:00Z',
            submitted_at: '2026-12-05T10:30:00Z',
          });
          return HttpResponse.json({ ok: true, review: current, notified: false });
        },
      ),
    );

    renderReview();

    fireEvent.click(
      await screen.findByRole('button', { name: '确认通过并继续' }),
    );

    const dialog = await screen.findByRole('dialog', { name: '确认通过' });
    expect(dialog).toHaveTextContent(
      '本次没有标记问题，确认全部合格并通过？',
    );
    fireEvent.click(
      within(dialog).getByRole('button', { name: '确认通过' }),
    );

    expect(
      await screen.findByText('已确认通过，等待会话继续'),
    ).toBeInTheDocument();
    expect(submitted).toBe(true);
  });

  it('shows the changes_requested state after submitting problems', async () => {
    let current = review({ marks: [mark('TC-001')] });
    server.use(
      reviewsHandler(() => current),
      testCasesHandler([testCase('TC-001', '登录成功返回会话')]),
      http.post(
        '/api/runs/P1/RUN-1/reviews/REV-cases-20261205T101500Z-1a2b/submit',
        () => {
          current = review({
            status: 'changes_requested',
            marks: [mark('TC-001')],
            submitted_at: '2026-12-05T10:30:00Z',
          });
          return HttpResponse.json({ ok: true, review: current });
        },
      ),
    );

    renderReview();

    fireEvent.click(
      await screen.findByRole('button', { name: '提交评审（1）' }),
    );

    expect(
      await screen.findByText(/已提交 1 条问题，等待代理返工/),
    ).toBeInTheDocument();
  });

  it('disables marking and submission on a stale review', async () => {
    server.use(
      reviewsHandler(() => review({ stale: true })),
      testCasesHandler([testCase('TC-001', '登录成功返回会话')]),
    );

    renderReview();

    expect(
      await screen.findByText(/产物.*已变更/),
    ).toBeInTheDocument();
    expect(await screen.findByText('TC-001')).toBeInTheDocument();
    expect(screen.getByLabelText('TC-001 有问题')).toBeDisabled();
    expect(
      screen.getByRole('button', { name: '确认通过并继续' }),
    ).toBeDisabled();
  });

  it('filters the list by search, module, and problem state', async () => {
    server.use(
      reviewsHandler(() => review({ marks: [mark('TC-002')] })),
      testCasesHandler([
        testCase('TC-001', '登录成功返回会话', 'S1 登录'),
        testCase('TC-002', '错误密码提示', 'S2 注册'),
      ]),
    );

    renderReview();

    expect(await screen.findByText('TC-001')).toBeInTheDocument();
    const search = screen.getByLabelText('搜索评审条目');
    fireEvent.change(search, { target: { value: 'TC-002' } });
    expect(screen.queryByText('TC-001')).not.toBeInTheDocument();
    expect(screen.getByText('TC-002')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByLabelText('只看有问题'));
    expect(screen.queryByText('TC-001')).not.toBeInTheDocument();
    expect(screen.getByText('TC-002')).toBeInTheDocument();
  });
});

function runStatus(overrides: Partial<RunStatus> = {}): RunStatus {
  return {
    run_id: 'RUN-1',
    project_id: 'P1',
    dag: 'first-design',
    state: 'running',
    current_phase: 'A8',
    active_phases: ['A8'],
    phases: { A8: { status: 'awaiting_review' } },
    gates: { G4: 'pass' },
    progress: { total_modules: 0, finished_modules: 0, running_modules: [] },
    pending_decisions: [],
    decisions: [],
    decision_errors: [],
    hitl: {
      requirement: false,
      strategy: false,
      test_points: false,
      cases: true,
    },
    last_event_at: '2026-12-05T10:15:00Z',
    ...overrides,
  };
}

function summary(overrides: Partial<ReviewSummary> = {}): ReviewSummary {
  return {
    review_id: 'REV-cases-20261205T101500Z-1a2b',
    stage: 'cases',
    phase: 'A8',
    round: 1,
    status: 'open',
    created_at: '2026-12-05T10:15:00Z',
    submitted_at: null,
    mark_count: 0,
    ...overrides,
  };
}

describe('review entry points', () => {
  it('shows the review tab and links pending reviews from the stage view', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1', () =>
        HttpResponse.json({
          ...runStatus({
            pending_reviews: [summary()],
            reviews: [summary()],
          }),
          runDir: '/tmp/run-1',
        }),
      ),
    );

    renderWithProviders(
      <Routes>
        <Route path="/runs/:projectId/:runId/*" element={<RunDetailPage />} />
      </Routes>,
      { route: '/runs/P1/RUN-1/stage' },
    );

    expect(
      await screen.findByRole('tab', { name: /评审/ }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('link', { name: '去评审' }),
    ).toHaveAttribute('href', '/runs/P1/RUN-1/review');
    expect(screen.getByRole('heading', { name: '待评审' })).toBeInTheDocument();
  });
});
