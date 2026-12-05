import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { readJson, runCli, tempDir } from './helpers.js';

const LEGACY_YAML = `- case_code: TC_CLI_LEGACY_001
  name: 命令行存量用例
  path: 存量/命令行
  case_type: 功能用例
  priority: Level3
  content:
    steps:
      - step: 执行操作
        expected: 操作成功
`;

const MAPPING = {
  cases: [
    {
      case_id: 'TC-CLI-LEGACY-001',
      requirement_ids: ['REQ-CLI-1'],
      test_point_ids: ['TP-CLI-1'],
      design_method: 'scenario',
      test_data: [{ user: 'cli-01' }],
    },
  ],
};

async function setup(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<{ runDir: string; mapping: string; reportPath: string }> {
  const dir = await tempDir(t);
  const source = join(dir.path, 'cases.yaml');
  await writeFile(source, LEGACY_YAML, 'utf8');
  const runDir = join(dir.path, 'run');
  const imported = await runCli([
    'import-cases',
    '--source',
    source,
    '--run-dir',
    runDir,
    '--project',
    'P1',
    '--json',
  ]);
  assert.equal(imported.status, 0, imported.stderr);
  const mapping = join(dir.path, 'mapping.json');
  await writeFile(mapping, JSON.stringify(MAPPING, null, 2), 'utf8');
  return {
    runDir,
    mapping,
    reportPath: join(runDir, 'artifacts', 'legacy-mapping-ir.json'),
  };
}

test('map-legacy-cases defaults to dry-run and reports projected eligibility', async (t) => {
  const { runDir, mapping, reportPath } = await setup(t);
  const importReportPath = join(runDir, 'artifacts', 'import-report-ir.json');

  const result = await runCli([
    'map-legacy-cases',
    '--run-dir',
    runDir,
    '--mapping',
    mapping,
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout) as Record<string, any>;
  assert.equal(output['applied'], false);
  assert.equal(output['publish_eligible'], true);
  assert.equal(output['summary']['total_cases'], 1);
  assert.equal(output['summary']['mapped'], 1);
  assert.equal(output['summary']['partial'], 0);
  assert.equal(String(output['mapping_report']), reportPath);
  assert.equal(existsSync(reportPath), false);
  const report = (await readJson(importReportPath)) as Record<string, any>;
  assert.equal(report['publish_eligible'], false);
});

test('map-legacy-cases --apply writes the mapping report and enables publishing', async (t) => {
  const { runDir, mapping, reportPath } = await setup(t);
  const importReportPath = join(runDir, 'artifacts', 'import-report-ir.json');

  const result = await runCli([
    'map-legacy-cases',
    '--run-dir',
    runDir,
    '--mapping',
    mapping,
    '--apply',
    '--json',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout) as Record<string, any>;
  assert.equal(output['applied'], true);
  assert.equal(output['publish_eligible'], true);
  assert.ok(existsSync(reportPath));

  const report = (await readJson(importReportPath)) as Record<string, any>;
  assert.equal(report['publish_eligible'], true);
  assert.equal(report['legacy_mapping']['status'], 'complete');

  const mappingReport = (await readJson(reportPath)) as Record<string, any>;
  assert.equal(mappingReport['artifact_type'], 'legacy_mapping_ir');
  assert.equal(mappingReport['publish_eligible'], true);

  const human = await runCli([
    'map-legacy-cases',
    '--run-dir',
    runDir,
    '--mapping',
    mapping,
  ]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /publish_eligible: true/);
  assert.match(human.stdout, /total=1 mapped=1 partial=0/);
});

test('map-legacy-cases rejects unknown case_id with exit code 1', async (t) => {
  const { runDir, reportPath } = await setup(t);
  const mapping = join(runDir, '..', 'unknown.json');
  await writeFile(
    mapping,
    JSON.stringify({ cases: [{ case_id: 'TC-NOPE' }] }),
    'utf8',
  );

  const result = await runCli([
    'map-legacy-cases',
    '--run-dir',
    runDir,
    '--mapping',
    mapping,
    '--apply',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TC-NOPE/);
  assert.equal(existsSync(reportPath), false);
});
