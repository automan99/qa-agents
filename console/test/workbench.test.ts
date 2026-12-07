import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { clearRunSignalCache } from '../src/runSignals.js';
import { clearWorkbenchCache, workbenchView } from '../src/workbench.js';
import { TOKEN } from './helpers.js';

const HASH = `sha256:${'a'.repeat(64)}`;

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

async function writeRun(
  productRoot: string,
  project: string,
  runId: string,
  run: Record<string, unknown>,
): Promise<void> {
  await writeJson(
    join(productRoot, '.atd', 'projects', project, 'runs', runId, 'run.json'),
    {
      run_id: runId,
      project_id: project,
      dag: 'first-design',
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-02T00:00:00Z',
      ...run,
    },
  );
}

async function writeDecision(
  productRoot: string,
  project: string,
  runId: string,
): Promise<void> {
  await writeJson(
    join(
      productRoot,
      '.atd',
      'projects',
      project,
      'runs',
      runId,
      'decisions',
      'DEC-D1.json',
    ),
    {
      schema_version: '1.0',
      decision_id: 'DEC-D1',
      run_id: runId,
      project_id: project,
      phase: 'A5',
      agent: null,
      kind: 'clarify',
      question: '退款时限？',
      context: null,
      options: [],
      allow_custom: false,
      blocking: true,
      dedupe_key: null,
      source_refs: [],
      status: 'open',
      answer: null,
      answered_via: null,
      answered_by: null,
      created_at: '2026-12-02T00:00:00Z',
      answered_at: null,
      expires_at: null,
      consumed_at: null,
    },
  );
}

async function writeReview(
  productRoot: string,
  project: string,
  runId: string,
): Promise<void> {
  await writeJson(
    join(
      productRoot,
      '.atd',
      'projects',
      project,
      'runs',
      runId,
      'reviews',
      'REV-1.json',
    ),
    {
      schema_version: '1.0',
      review_id: 'REV-1',
      run_id: runId,
      project_id: project,
      dag: 'first-design',
      stage: 'cases',
      phase: 'A8',
      round: 1,
      previous_review_id: null,
      status: 'open',
      targets: [
        {
          artifact: 'test_case_ir',
          path: 'artifacts/test-case-ir.json',
          item_kind: 'test_case',
          content_hash: HASH,
          item_count: 1,
        },
      ],
      item_hashes: { 'TC-1': HASH },
      marks: [],
      changed_items: [],
      created_at: '2026-12-02T00:00:00Z',
      created_by: 'test',
      submitted_at: null,
      submitted_by: null,
      approved_at: null,
      approved_by: null,
      cancelled_at: null,
      cancel_reason: null,
    },
  );
}

async function fixture(): Promise<{
  productRoot: string;
  config: ReturnType<typeof loadConfig>;
}> {
  const productRoot = await mkdtemp(join(tmpdir(), 'atd-workbench-'));
  await writeRun(productRoot, 'P1', 'RUN-1', {
    state: 'running',
    phases: { A5: { status: 'running' } },
    gates: { G3: 'fail' },
  });
  await writeDecision(productRoot, 'P1', 'RUN-1');
  await writeReview(productRoot, 'P1', 'RUN-1');
  await writeRun(productRoot, 'P2', 'RUN-2', {
    dag: 'automation',
    state: 'passed',
    phases: { A8: { status: 'passed', finished_at: '2026-12-05T10:00:00Z' } },
    gates: {},
  });
  await mkdir(
    join(
      productRoot,
      '.atd',
      'projects',
      'P2',
      'runs',
      'RUN-2',
      'final',
    ),
    { recursive: true },
  );
  await writeFile(
    join(
      productRoot,
      '.atd',
      'projects',
      'P2',
      'runs',
      'RUN-2',
      'final',
      'automation-report.md',
    ),
    '# 自动化测试报告\n',
  );
  await writeRun(productRoot, 'P2', 'RUN-3', {
    state: 'passed',
    phases: { A8: { status: 'passed', finished_at: '2026-12-04T10:00:00Z' } },
    gates: {},
  });
  await writeJson(join(productRoot, 'cases', '交易', '订单退款', 'cases.yaml'), [
    {
      case_code: 'TC-RF-001',
      name: '退款',
      path: '退款流程',
      case_type: '功能用例',
      priority: 'Level1',
      content: { preconditions: [], steps: [] },
    },
  ]);
  await writeFile(
    join(productRoot, 'cases', '交易', '订单退款', 'test_misc.py'),
    'def test_misc():\n    pass\n',
  );
  return {
    productRoot,
    config: loadConfig({
      root: join(productRoot, '.atd'),
      productRoot,
      token: TOKEN,
    }),
  };
}

test('workbench aggregates inbox, running, completed, and health', async () => {
  clearRunSignalCache();
  clearWorkbenchCache();
  const { config } = await fixture();
  const view = await workbenchView(config);

  assert.equal(view.inbox.length, 3);
  assert.deepEqual(
    view.inbox.map((item) => item.kind).sort(),
    ['decision', 'gate', 'review'],
  );
  assert.equal(view.inbox[0].kind, 'gate');
  assert.equal(view.inbox[0].tone, 'danger');
  assert.ok(view.inbox.slice(1).every((item) => item.tone === 'warning'));
  const gate = view.inbox.find((item) => item.kind === 'gate');
  assert.equal(gate?.tone, 'danger');
  assert.match(gate?.reason ?? '', /G3/);
  assert.equal(gate?.href, '/runs/P1/RUN-1/gates');
  const decision = view.inbox.find((item) => item.kind === 'decision');
  assert.equal(decision?.href, '/runs/P1/RUN-1/overview');
  const review = view.inbox.find((item) => item.kind === 'review');
  assert.equal(review?.href, '/runs/P1/RUN-1/review');

  assert.equal(view.running.length, 1);
  assert.equal(view.running[0].runId, 'RUN-1');
  assert.equal(view.running[0].currentPhase, 'A5');

  assert.equal(view.completed.length, 2);
  assert.equal(view.completed[0].runId, 'RUN-2');
  assert.equal(view.completed[0].completedAt, '2026-12-05T10:00:00Z');
  assert.equal(view.completed[0].hasReport, true);
  const plainCompleted = view.completed.find(
    (item) => item.runId === 'RUN-3',
  );
  assert.equal(plainCompleted?.hasReport, false);

  assert.ok(
    view.health.items.some((item) => item.kind === 'missing_design'),
  );
  assert.ok(
    view.health.items.some((item) => item.kind === 'unlinked_scripts'),
  );
  assert.match(
    view.health.items.find((item) => item.kind === 'missing_design')?.detail ??
      '',
    /订单退款/,
  );
  assert.match(
    view.health.items.find((item) => item.kind === 'unlinked_scripts')
      ?.detail ?? '',
    /订单退款/,
  );
  assert.equal(view.counts.pending, 3);
});

test('workbench degrades to empty inbox when the batch is unavailable', async () => {
  clearRunSignalCache();
  clearWorkbenchCache();
  const productRoot = await mkdtemp(join(tmpdir(), 'atd-workbench-empty-'));
  const config = loadConfig({
    root: join(productRoot, '.atd'),
    productRoot,
    token: TOKEN,
    pluginRoot: '/nonexistent-plugin',
  });
  const view = await workbenchView(config);
  assert.deepEqual(view.inbox, []);
  assert.deepEqual(view.running, []);
  assert.deepEqual(view.completed, []);
  assert.ok(view.warnings.length > 0);
});
