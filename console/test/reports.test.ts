import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { TOKEN } from './helpers.js';

const AUTH = { 'x-atd-token': TOKEN };
const MAX_REPORT_BYTES = 2 * 1024 * 1024;

interface FixtureOptions {
  run?: Record<string, unknown>;
  designReport?: string | null;
  automationReport?: string | null;
  artifacts?: string[];
}

async function fixtureRoot(options: FixtureOptions = {}): Promise<{
  root: string;
  runDir: string;
}> {
  const root = await mkdtemp(join(tmpdir(), 'atd-console-reports-'));
  const runDir = join(root, 'projects', 'P1', 'runs', 'RUN-1');
  await mkdir(join(runDir, 'final'), { recursive: true });
  await writeFile(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'RUN-1',
      project_id: 'P1',
      state: 'completed',
      ...(options.run ?? {}),
    }),
  );
  if (options.designReport != null) {
    await writeFile(
      join(runDir, 'final', 'test-design-report.md'),
      options.designReport,
    );
  }
  if (options.automationReport != null) {
    await writeFile(
      join(runDir, 'final', 'automation-report.md'),
      options.automationReport,
    );
  }
  if (options.artifacts?.length) {
    const artifactsDir = join(runDir, 'artifacts');
    await mkdir(artifactsDir, { recursive: true });
    for (const name of options.artifacts) {
      await writeFile(join(artifactsDir, name), '{}');
    }
  }
  return { root, runDir };
}

const COMBINED_RUN = {
  dag: 'first-design',
  workflow_plan: {
    steps: [
      {
        step_id: 'S1',
        kind: 'first-design',
        dag: 'first-design',
        enabled: true,
        reason: 'initial design',
        status: 'completed',
      },
      {
        step_id: 'S2',
        kind: 'automation',
        dag: 'automation',
        enabled: true,
        reason: 'automation=full',
        status: 'completed',
      },
    ],
  },
  capability_profile: {
    automation: {
      enabled: true,
      scope: 'full',
      scenes: ['common'],
      execution_adapter: 'pytest-local',
      profile_source: 'init-run',
    },
  },
};

async function withServer(
  root: string,
  run: (app: ReturnType<typeof buildServer>) => Promise<void>,
): Promise<void> {
  const app = buildServer(loadConfig({ root, token: TOKEN }));
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

test('lists and reads both reports on a combined run', async () => {
  const { root } = await fixtureRoot({
    run: COMBINED_RUN,
    designReport: '# 测试设计报告\n\n设计正文。\n',
    automationReport: '# 自动化测试报告\n\n自动化正文。\n',
  });
  await withServer(root, async (app) => {
    const list = await app.inject({
      url: '/api/runs/P1/RUN-1/reports',
      headers: AUTH,
    });
    assert.equal(list.statusCode, 200);
    const items = list.json().items as Array<Record<string, unknown>>;
    assert.deepEqual(
      items.map((item) => item.kind),
      ['design', 'automation'],
    );
    assert.deepEqual(
      items.map((item) => item.gateId),
      ['G5', 'E-G5'],
    );
    assert.deepEqual(
      items.map((item) => item.filename),
      ['test-design-report.md', 'automation-report.md'],
    );
    assert.deepEqual(
      items.map((item) => item.title),
      ['测试设计报告', '自动化测试报告'],
    );
    assert.ok(items.every((item) => item.available === true));
    for (const item of items) {
      assert.equal(typeof item.generatedAt, 'string');
      assert.ok(!Number.isNaN(Date.parse(item.generatedAt as string)));
    }

    const design = await app.inject({
      url: '/api/runs/P1/RUN-1/reports/design',
      headers: AUTH,
    });
    assert.equal(design.statusCode, 200);
    assert.equal(design.json().kind, 'design');
    assert.match(design.json().markdown, /设计正文/);

    const automation = await app.inject({
      url: '/api/runs/P1/RUN-1/reports/automation',
      headers: AUTH,
    });
    assert.equal(automation.statusCode, 200);
    assert.equal(automation.json().kind, 'automation');
    assert.match(automation.json().markdown, /自动化正文/);
  });
});

test('legacy run without workflow_plan infers both reports', async () => {
  const { root } = await fixtureRoot({
    run: {
      dag: 'first-design',
      capability_profile: {
        automation: { enabled: true, scope: 'full' },
      },
    },
    designReport: 'design',
    automationReport: 'automation',
  });
  await withServer(root, async (app) => {
    const list = await app.inject({
      url: '/api/runs/P1/RUN-1/reports',
      headers: AUTH,
    });
    assert.equal(list.statusCode, 200);
    const items = list.json().items as Array<Record<string, unknown>>;
    assert.deepEqual(
      items.map((item) => `${item.kind}:${item.gateId}`),
      ['design:G5', 'automation:E-G5'],
    );
  });
});

test('legacy incremental scope uses change automation gate', async () => {
  const { root } = await fixtureRoot({
    run: {
      dag: 'first-design',
      capability_profile: {
        automation: { enabled: true, scope: 'incremental' },
      },
    },
    designReport: 'design',
    automationReport: 'automation',
  });
  await withServer(root, async (app) => {
    const list = await app.inject({
      url: '/api/runs/P1/RUN-1/reports',
      headers: AUTH,
    });
    assert.equal(list.statusCode, 200);
    const items = list.json().items as Array<Record<string, unknown>>;
    assert.deepEqual(
      items.map((item) => `${item.kind}:${item.gateId}`),
      ['design:G5', 'automation:E-C-G5'],
    );
  });
});

test('automation artifacts alone imply the automation report', async () => {
  const { root } = await fixtureRoot({
    run: { dag: 'first-design' },
    designReport: 'design',
    automationReport: 'automation',
    artifacts: ['execution-report-ir.json'],
  });
  await withServer(root, async (app) => {
    const list = await app.inject({
      url: '/api/runs/P1/RUN-1/reports',
      headers: AUTH,
    });
    assert.equal(list.statusCode, 200);
    const items = list.json().items as Array<Record<string, unknown>>;
    assert.deepEqual(
      items.map((item) => item.kind),
      ['design', 'automation'],
    );
  });
});

test('workflow steps take precedence over legacy automation signals', async () => {
  const { root } = await fixtureRoot({
    run: {
      dag: 'first-design',
      workflow_plan: {
        steps: [
          {
            step_id: 'S1',
            kind: 'first-design',
            dag: 'first-design',
            enabled: true,
            reason: 'initial design',
            status: 'completed',
          },
        ],
      },
      capability_profile: {
        automation: { enabled: true, scope: 'full' },
      },
    },
    designReport: 'design',
    // 磁盘上存在自动化报告，但 steps 没有自动化 step，因此不得列出。
    automationReport: 'automation',
  });
  await withServer(root, async (app) => {
    const list = await app.inject({
      url: '/api/runs/P1/RUN-1/reports',
      headers: AUTH,
    });
    assert.equal(list.statusCode, 200);
    assert.deepEqual(
      (list.json().items as Array<Record<string, unknown>>).map(
        (item) => item.kind,
      ),
      ['design'],
    );

    const detail = await app.inject({
      url: '/api/runs/P1/RUN-1/reports/automation',
      headers: AUTH,
    });
    assert.equal(detail.statusCode, 404);
    assert.equal(detail.json().error, 'report_not_expected');
  });
});

test('change and automation-change steps use change gates', async () => {
  const { root } = await fixtureRoot({
    run: {
      dag: 'change',
      workflow_plan: {
        steps: [
          {
            step_id: 'S1',
            kind: 'change',
            dag: 'change',
            enabled: true,
            reason: 'doc changes',
            status: 'completed',
          },
          {
            step_id: 'S2',
            kind: 'automation-change',
            dag: 'automation-change',
            enabled: true,
            reason: 'automation=full',
            status: 'completed',
          },
        ],
      },
    },
    designReport: 'design',
    automationReport: 'automation',
  });
  await withServer(root, async (app) => {
    const list = await app.inject({
      url: '/api/runs/P1/RUN-1/reports',
      headers: AUTH,
    });
    assert.equal(list.statusCode, 200);
    const items = list.json().items as Array<Record<string, unknown>>;
    assert.deepEqual(
      items.map((item) => `${item.kind}:${item.gateId}`),
      ['design:C-G4', 'automation:E-C-G5'],
    );
  });
});

test('missing report file stays expected but unavailable', async () => {
  const { root } = await fixtureRoot({
    run: COMBINED_RUN,
    designReport: 'design',
    automationReport: null,
  });
  await withServer(root, async (app) => {
    const list = await app.inject({
      url: '/api/runs/P1/RUN-1/reports',
      headers: AUTH,
    });
    assert.equal(list.statusCode, 200);
    const items = list.json().items as Array<Record<string, unknown>>;
    const automation = items.find((item) => item.kind === 'automation');
    assert.ok(automation);
    assert.equal(automation.available, false);
    assert.equal(automation.generatedAt, null);

    const detail = await app.inject({
      url: '/api/runs/P1/RUN-1/reports/automation',
      headers: AUTH,
    });
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.json().available, false);
    assert.equal(detail.json().markdown, null);
  });
});

test('a report that is not expected returns 404', async () => {
  const { root } = await fixtureRoot({
    run: { dag: 'first-design' },
    designReport: 'design',
  });
  await withServer(root, async (app) => {
    const list = await app.inject({
      url: '/api/runs/P1/RUN-1/reports',
      headers: AUTH,
    });
    assert.equal(list.statusCode, 200);
    assert.deepEqual(
      (list.json().items as Array<Record<string, unknown>>).map(
        (item) => item.kind,
      ),
      ['design'],
    );

    const detail = await app.inject({
      url: '/api/runs/P1/RUN-1/reports/automation',
      headers: AUTH,
    });
    assert.equal(detail.statusCode, 404);
    assert.equal(detail.json().error, 'report_not_expected');
  });
});

test('rejects an unknown report kind', async () => {
  const { root } = await fixtureRoot({
    run: COMBINED_RUN,
    designReport: 'design',
  });
  await withServer(root, async (app) => {
    const response = await app.inject({
      url: '/api/runs/P1/RUN-1/reports/bogus',
      headers: AUTH,
    });
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error, 'invalid_report_kind');
  });
});

test('oversized report returns 413', async () => {
  const { root } = await fixtureRoot({
    run: COMBINED_RUN,
    designReport: Buffer.alloc(MAX_REPORT_BYTES + 1, 0x61).toString('utf8'),
    automationReport: 'automation',
  });
  await withServer(root, async (app) => {
    const response = await app.inject({
      url: '/api/runs/P1/RUN-1/reports/design',
      headers: AUTH,
    });
    assert.equal(response.statusCode, 413);
    assert.equal(response.json().error, 'report_too_large');
  });
});

test('unreadable report file returns 500', async () => {
  const { root, runDir } = await fixtureRoot({
    run: { dag: 'first-design' },
  });
  // 目录存在但不是可读文件：stat 判为 available:false，读取时抛非 ENOENT。
  await mkdir(join(runDir, 'final', 'test-design-report.md'));
  await withServer(root, async (app) => {
    const response = await app.inject({
      url: '/api/runs/P1/RUN-1/reports/design',
      headers: AUTH,
    });
    assert.equal(response.statusCode, 500);
    assert.equal(response.json().error, 'report_read_failed');
  });
});

test('missing run returns 404 and traversal run id returns 400', async () => {
  const { root } = await fixtureRoot({
    run: COMBINED_RUN,
    designReport: 'design',
  });
  await withServer(root, async (app) => {
    const missing = await app.inject({
      url: '/api/runs/P1/NOPE/reports',
      headers: AUTH,
    });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error, 'run_not_found');

    const traversal = await app.inject({
      url: '/api/runs/P1/..%2F..%2Fsecret/reports',
      headers: AUTH,
    });
    assert.equal(traversal.statusCode, 400);
  });
});
