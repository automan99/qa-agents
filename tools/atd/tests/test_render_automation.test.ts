import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { render_automation_document } from '../render_automation.js';

/** 最小自动化产物集合；每个测试使用独立副本，避免相互污染。 */
function makeArtifacts(): Record<string, any> {
  return {
    automation_design_ir: { bindings: [], capabilities: [], unresolved: [] },
    automation_plan_ir: {
      code_root: 'workspace/code',
      target_root: 'target',
      shards: [],
      items: [
        {
          case_id: 'TC-1',
          code_artifact: 'tests/test_tc_1.py',
          automation_disposition: 'auto',
          scenes: ['common'],
        },
      ],
    },
    code_manifest: {
      code_root: 'workspace/code',
      artifacts: [
        {
          path: 'tests/test_tc_1.py',
          status: 'verified',
          source_case_ids: ['TC-1'],
        },
      ],
    },
    execution_report_ir: {
      runs: [
        {
          run_id: 'RUN-A',
          adapter: 'mock-pytest',
          started_at: '2026-01-01T00:00:00Z',
          finished_at: '2026-01-01T00:01:00Z',
          results: [
            {
              case_id: 'TC-1',
              status: 'passed',
              failure_category: null,
              message: null,
            },
            {
              case_id: 'TC-2',
              status: 'failed',
              failure_category: 'sut_bug',
              message: 'boom',
            },
          ],
        },
      ],
    },
    automation_coverage_ir: {
      summary: { total: 2, designed: 2, automated: 2, verified: 1 },
    },
    automation_review_report: {
      verdict: 'pass',
      findings: [],
      reviewer_role: 'independent-reviewer',
    },
    publish_record: {
      status: 'published',
      dry_run: false,
      baseline_id: 'BASE-1',
      target_root: 'target',
      files: [],
      error: null,
    },
  };
}

test('renders required deterministic sections and execution summary', () => {
  const document = render_automation_document(makeArtifacts());

  assert.match(document, /^# 自动化测试报告$/m);
  assert.ok(document.includes('## 5. 执行结果'));
  assert.ok(document.includes('## 7. 自动化覆盖'));
  assert.ok(document.includes('## 9. 封存与发布'));
  assert.ok(document.includes('## 10. 变更范围'));
  assert.ok(document.includes('通过 1'));
  assert.ok(document.includes('失败 1'));
  assert.ok(document.includes('sut_bug'));
  assert.ok(document.includes('boom'));
  assert.ok(document.includes('BASE-1'));
  assert.ok(document.includes('published'));
  assert.ok(document.includes('本次不是自动化变更运行。'));
  assert.ok(!document.includes('## 12. 装配说明'));
});

test('missing execution report says missing instead of fabricating zero passes', () => {
  const artifacts = makeArtifacts();
  delete artifacts.execution_report_ir;

  const document = render_automation_document(artifacts);

  assert.ok(document.includes('未生成执行报告'));
  assert.ok(!document.includes('通过 0'));
});

test('escapes untrusted table cells', () => {
  const artifacts = makeArtifacts();
  artifacts.automation_plan_ir.items[0].title = '<script>alert(1)</script>';

  const document = render_automation_document(artifacts);

  assert.ok(document.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!document.includes('<script>'));
});

test('is deterministic across repeated renders', () => {
  const first = render_automation_document(makeArtifacts());
  const second = render_automation_document(makeArtifacts());

  assert.equal(first, second);
});

test('renders narrative as section 12 only when provided', () => {
  const document = render_automation_document(makeArtifacts(), {
    execution_summary: '执行摘要',
  });

  assert.ok(document.includes('## 12. 装配说明'));
  assert.ok(document.includes('执行摘要'));
});

test('reads baseline manifest from baselineDir', () => {
  const baselineDir = mkdtempSync(join(tmpdir(), 'atd-render-baseline-'));
  try {
    writeFileSync(
      join(baselineDir, 'automation-baseline-manifest.json'),
      JSON.stringify({
        baseline_id: 'BASE-X',
        run_id: 'RUN-A',
        adapter: 'mock-pytest',
      }),
    );

    const document = render_automation_document(makeArtifacts(), null, {
      baselineDir,
    });

    assert.ok(document.includes('BASE-X'));
    assert.ok(!document.includes('基线 manifest 读取失败'));
  } finally {
    rmSync(baselineDir, { recursive: true, force: true });
  }
});

test('baseline manifest read failure does not throw', () => {
  const baselineDir = mkdtempSync(join(tmpdir(), 'atd-render-missing-'));
  try {
    const document = render_automation_document(makeArtifacts(), null, {
      baselineDir,
    });

    assert.ok(document.includes('基线 manifest 读取失败'));
  } finally {
    rmSync(baselineDir, { recursive: true, force: true });
  }
});

test('legacy publish_record_ir uses applied to derive published status', () => {
  const artifacts = makeArtifacts();
  delete artifacts.publish_record;
  artifacts.publish_record_ir = {
    status: 'published',
    applied: true,
    target_root: 'target',
    files: [],
    baseline_id: 'BASE-OLD',
  };

  const document = render_automation_document(artifacts);

  assert.ok(document.includes('BASE-OLD'));
  assert.ok(document.includes('published'));
  assert.ok(document.includes('已发布：是'));
});

test('legacy publish_record_ir with applied=false is not published', () => {
  const artifacts = makeArtifacts();
  delete artifacts.publish_record;
  artifacts.publish_record_ir = {
    status: 'published',
    applied: false,
    target_root: 'target',
    files: [],
    baseline_id: 'BASE-OLD',
  };

  const document = render_automation_document(artifacts);

  assert.ok(document.includes('已发布：否'));
});

test('dry-run publish is not reported as published', () => {
  const artifacts = makeArtifacts();
  artifacts.publish_record.dry_run = true;

  const document = render_automation_document(artifacts);

  assert.ok(document.includes('已发布：否'));
});
