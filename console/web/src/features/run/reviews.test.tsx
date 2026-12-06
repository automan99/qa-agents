import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import type {
  RequirementView,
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
  return [
    http.get('/api/runs/P1/RUN-1/reviews', () =>
      HttpResponse.json({ items: [getReview()], errors: [] }),
    ),
    http.get('/api/runs/P1/RUN-1/reviews/:reviewId', () =>
      HttpResponse.json(getReview()),
    ),
  ];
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
      ...reviewsHandler(() => current),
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
      ...reviewsHandler(() => current),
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
      ...reviewsHandler(() => current),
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
      ...reviewsHandler(() => review({ stale: true })),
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
      ...reviewsHandler(() => review({ marks: [mark('TC-002')] })),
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

  it('switches review object between test points and cases', async () => {
    const testPointsReview = review({
      review_id: 'REV-TP',
      stage: 'test_points',
      phase: 'A5',
      targets: [
        {
          artifact: 'test-point-ir.json',
          path: 'artifacts/test-point-ir.json',
          item_kind: 'test_point',
          content_hash: 'sha256:tp',
          item_count: 1,
        },
      ],
      item_hashes: { 'TP-1': 'sha256:tp' },
    });
    const casesReview = review({
      review_id: 'REV-TC',
      stage: 'cases',
      phase: 'A8',
    });
    server.use(
      http.get('/api/runs/P1/RUN-1/reviews', () =>
        HttpResponse.json({
          items: [testPointsReview, casesReview],
          errors: [],
        }),
      ),
      http.get('/api/runs/P1/RUN-1/reviews/:reviewId', ({ params }) =>
        HttpResponse.json(
          params.reviewId === 'REV-TP' ? testPointsReview : casesReview,
        ),
      ),
      http.get('/api/runs/P1/RUN-1/views/test-points', () =>
        HttpResponse.json({
          kind: 'test_points',
          items: [
            {
              id: 'TP-1',
              title: '测试点一',
              module: 'M',
              category: '',
              status: 'covered',
              requirementIds: [],
              ruleIds: [],
              designMethods: [],
              coverageDimensions: [],
              interfaceRefs: [],
              sourceRefs: [],
            },
          ],
        }),
      ),
      testCasesHandler([testCase('TC-001', '登录成功返回会话')]),
    );

    renderReview();

    expect(await screen.findByText('TP-1')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '测试点 1' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '用例 1' }));

    expect(await screen.findByText(/评审 · 用例/)).toBeInTheDocument();
    expect(await screen.findByText('TC-001')).toBeInTheDocument();
  });

  it('defaults to the pending stage instead of an approved older stage', async () => {
    const approvedRequirement = requirementReview({
      review_id: 'REV-REQ',
      status: 'approved',
      active: true,
    });
    const openCases = review({
      review_id: 'REV-TC',
      status: 'open',
      active: true,
    });
    server.use(
      http.get('/api/runs/P1/RUN-1/reviews', () =>
        HttpResponse.json({
          items: [approvedRequirement, openCases],
          errors: [],
        }),
      ),
      http.get('/api/runs/P1/RUN-1/reviews/:reviewId', ({ params }) =>
        HttpResponse.json(
          params.reviewId === 'REV-REQ' ? approvedRequirement : openCases,
        ),
      ),
      testCasesHandler([testCase('TC-001', '登录成功返回会话')]),
    );

    renderReview();

    expect(await screen.findByText(/评审 · 用例/)).toBeInTheDocument();
    expect(await screen.findByText('TC-001')).toBeInTheDocument();
  });

  it('filters review items to the selected tree node', async () => {
    server.use(
      ...reviewsHandler(() => review()),
      testCasesHandler([
        testCase('TC-001', '登录成功返回会话', 'S1 登录'),
        testCase('TC-002', '错误密码提示', 'S2 注册'),
      ]),
      http.get('/api/runs/P1/RUN-1/tree', () =>
        HttpResponse.json({
          kind: 'tree',
          type: 'test_cases',
          roots: [
            {
              id: 'node-login',
              kind: 'feature',
              label: '登录',
              count: 1,
              children: [],
              leaves: [{ id: 'TC-001', title: '登录成功返回会话' }],
            },
            {
              id: 'node-register',
              kind: 'feature',
              label: '注册',
              count: 1,
              children: [],
              leaves: [{ id: 'TC-002', title: '错误密码提示' }],
            },
          ],
        }),
      ),
    );

    renderReview();

    expect(await screen.findByText('TC-001')).toBeInTheDocument();
    expect(screen.getByText('TC-002')).toBeInTheDocument();

    fireEvent.click(
      await screen.findByRole('button', { name: '登录' }),
    );

    expect(screen.queryByText('TC-002')).not.toBeInTheDocument();
    expect(screen.getByText('TC-001')).toBeInTheDocument();
  });
});

function requirementView(): RequirementView {
  return {
    id: 'REQ-1',
    title: '登录需求',
    description: '用户可以使用账号密码登录',
    type: 'functional',
    priority: 'P0',
    status: 'active',
    trustLevel: 'high',
    confidence: 0.9,
    sourceRefs: [],
    ambiguities: [],
    coveredTestPointIds: [],
    uncovered: false,
  };
}

function requirementReview(overrides: Partial<ReviewView> = {}): ReviewView {
  return review({
    stage: 'requirement',
    phase: 'A1',
    targets: [
      {
        artifact: 'requirement-ir.json',
        path: 'artifacts/requirement-ir.json',
        item_kind: 'artifact',
        content_hash: 'sha256:req',
        item_count: 1,
      },
      {
        artifact: 'business-rule-ir.json',
        path: 'artifacts/business-rule-ir.json',
        item_kind: 'artifact',
        content_hash: 'sha256:rules',
        item_count: 1,
      },
    ],
    item_hashes: {
      'requirement-ir.json': 'sha256:req',
      'business-rule-ir.json': 'sha256:rules',
    },
    ...overrides,
  });
}

describe('whole-artifact review and history', () => {
  it('reviews requirement artifacts as whole documents', async () => {
    let posted: unknown = null;
    const current = requirementReview();
    server.use(
      ...reviewsHandler(() => current),
      http.get('/api/runs/P1/RUN-1/views/requirements', () =>
        HttpResponse.json({
          kind: 'requirements',
          items: [requirementView()],
        }),
      ),
      http.post(
        '/api/runs/P1/RUN-1/reviews/REV-cases-20261205T101500Z-1a2b/marks',
        async ({ request }) => {
          posted = await request.json();
          return HttpResponse.json({
            ...current,
            marks: [
              mark('requirement-ir.json', {
                artifact: 'requirement-ir.json',
                item_kind: 'artifact',
              }),
            ],
          });
        },
      ),
    );

    renderReview();

    expect(await screen.findByText('登录需求')).toBeInTheDocument();
    expect(screen.getByText('business-rule-ir.json')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('requirement-ir.json 有问题'));
    fireEvent.change(screen.getByLabelText('说明'), {
      target: { value: '需求缺少边界条件' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(posted).toEqual({
        item_id: 'requirement-ir.json',
        note: '需求缺少边界条件',
      });
    });
  });

  it('shows the change C2 summary for change runs', async () => {
    const changeReview = requirementReview({
      dag: 'change',
      phase: 'C2',
      targets: [
        {
          artifact: 'change-ir.json',
          path: 'artifacts/change-ir.json',
          item_kind: 'artifact',
          content_hash: 'sha256:change',
          item_count: 1,
        },
      ],
      item_hashes: { 'change-ir.json': 'sha256:change' },
    });
    server.use(
      ...reviewsHandler(() => changeReview),
      http.get('/api/runs/P1/RUN-1/artifacts/change-ir.json', () =>
        HttpResponse.json({
          key: 'change-ir.json',
          artifactType: 'change_ir',
          data: {
            changes: [
              {
                change_id: 'CHG-1',
                change_type: 'MODIFY',
                entity_type: 'requirement',
                entity_id: 'REQ-1',
                requires_confirmation: true,
                after: { description: '退款时限从 7 天改为 15 天' },
              },
            ],
          },
        }),
      ),
    );

    renderReview();

    expect(await screen.findByText('CHG-1')).toBeInTheDocument();
    expect(screen.getByText('MODIFY')).toBeInTheDocument();
    expect(screen.getByText(/requirement:REQ-1/)).toBeInTheDocument();
    expect(
      screen.getByText(/退款时限从 7 天改为 15 天/),
    ).toBeInTheDocument();
    expect(screen.getByText('需要确认')).toBeInTheDocument();
  });

  it('saves all four project hitl toggles in one request', async () => {
    let putBody: unknown = null;
    server.use(
      ...reviewsHandler(() => review()),
      testCasesHandler([testCase('TC-001', '登录成功返回会话')]),
      http.get('/api/projects/P1/hitl', () =>
        HttpResponse.json({
          config: {
            requirement: false,
            strategy: false,
            test_points: false,
            cases: true,
          },
          exists: true,
          path: '/tmp/projects/P1/config.json',
        }),
      ),
      http.put('/api/projects/P1/hitl', async ({ request }) => {
        putBody = await request.json();
        return HttpResponse.json({
          config: {
            requirement: true,
            strategy: false,
            test_points: false,
            cases: false,
          },
        });
      }),
    );

    renderReview();

    fireEvent.click(await screen.findByRole('button', { name: '项目默认' }));
    const dialog = await screen.findByRole('dialog', { name: '项目默认' });

    fireEvent.click(await within(dialog).findByLabelText('需求确认'));
    fireEvent.click(within(dialog).getByLabelText('用例确认'));
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(putBody).toEqual({
        requirement: true,
        strategy: false,
        test_points: false,
        cases: false,
      });
    });
  });

  it('shows previous rounds as read-only history', async () => {
    const active = review({
      review_id: 'REV-cases-20261205T103000Z-2b3c',
      round: 2,
      marks: [mark('TC-001')],
    });
    const previous = review({
      review_id: 'REV-cases-20261205T101500Z-1a2b',
      round: 1,
      status: 'changes_requested',
      active: false,
      marks: [mark('TC-002', { note: '旧问题：缺少预期结果' })],
    });
    server.use(
      http.get('/api/runs/P1/RUN-1/reviews', () =>
        HttpResponse.json({ items: [previous, active], errors: [] }),
      ),
      http.get('/api/runs/P1/RUN-1/reviews/:reviewId', () =>
        HttpResponse.json(active),
      ),
      testCasesHandler([
        testCase('TC-001', '登录成功返回会话'),
        testCase('TC-002', '错误密码提示'),
      ]),
    );

    renderReview();

    const heading = await screen.findByRole('heading', { name: /历史轮次/ });
    const historySection = heading.closest('section');
    expect(historySection).not.toBeNull();
    const history = within(historySection as HTMLElement);
    expect(history.getByText(/第 1 轮/)).toBeInTheDocument();
    expect(history.getByText(/旧问题：缺少预期结果/)).toBeInTheDocument();
    expect(
      history.queryByRole('button', { name: /有问题|保存/ }),
    ).not.toBeInTheDocument();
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
  it('shows the review tab and links pending reviews from the overview', async () => {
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
      { route: '/runs/P1/RUN-1/overview' },
    );

    expect(
      await screen.findByRole('tab', { name: /评审/ }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('link', { name: /去评审/ }),
    ).toHaveAttribute('href', '/runs/P1/RUN-1/review');
    expect(screen.getByText('产物审核')).toBeInTheDocument();
  });
});
