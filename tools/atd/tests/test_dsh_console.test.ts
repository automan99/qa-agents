import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';

import { repoPath, tempDir } from './helpers.js';

const execFileAsync = promisify(execFile);

interface TempDirTestContext {
  after: (fn: () => void | Promise<void>) => void;
}

async function buildBundle(t: TempDirTestContext): Promise<string> {
  const tmp = await tempDir(t);
  const out = join(tmp.path, 'dist');
  await execFileAsync(
    process.execPath,
    [repoPath('build.mjs'), '--target', 'dsh', '--out', out],
    { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 },
  );
  return join(out, 'dsh');
}

test('console tool is registered in the tool specs', () => {
  const script =
    "import('./lib/tools.js').then(m => {" +
    'const names=m.TOOL_SPECS.map(t=>t.name);' +
    "const spec=m.TOOL_SPECS.find(t=>t.name==='atd_console');" +
    'console.log(JSON.stringify({names,spec}))' +
    '})';
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: repoPath('packaging', 'dsh'),
  });
  assert.equal(result.status, 0, String(result.stderr));
  const payload = JSON.parse(String(result.stdout)) as {
    names: string[];
    spec: { transport: string; parameters: Record<string, unknown> };
  };
  assert.ok(payload.names.includes('atd_console'));
  const spec = payload.spec;
  assert.equal(spec.transport, 'node');
  for (const parameter of ['action', 'root', 'port', 'rules_root']) {
    assert.ok(parameter in spec.parameters, parameter);
  }
});

test('start, status and stop the real console', async (t) => {
  const bundle = await buildBundle(t);
  const tmp = await tempDir(t);
  const runRoot = join(tmp.path, 'project', '.atd');
  const script =
    "import { startConsole, stopConsole, consoleStatus } " +
    "from './lib/console.js';" +
    'const root=process.argv[1];' +
    'const before=await consoleStatus({root});' +
    'const started=await startConsole({root,port:0});' +
    "const health=await fetch(new URL('/api/health',started.url));" +
    'const afterStart=await consoleStatus({root});' +
    'const stopped=await stopConsole({root});' +
    'await new Promise(r=>setTimeout(r,300));' +
    'const afterStop=await consoleStatus({root});' +
    'console.log(JSON.stringify({before,started,' +
    'health:health.status,afterStart,stopped,afterStop}))';
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script, runRoot],
    { cwd: bundle, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 },
  );
  assert.equal(result.status, 0, String(result.stderr));
  const payload = JSON.parse(String(result.stdout)) as {
    before: { running: boolean };
    started: { running: boolean; port: number; url: string };
    health: number;
    afterStart: { running: boolean };
    stopped: { running: boolean };
    afterStop: { running: boolean };
  };
  assert.equal(payload.before.running, false);
  assert.equal(payload.started.running, true);
  assert.ok(payload.started.port > 0);
  assert.ok(payload.started.url.includes('token='));
  assert.equal(payload.health, 200);
  assert.equal(payload.afterStart.running, true);
  assert.equal(payload.stopped.running, false);
  assert.equal(payload.afterStop.running, false);
  assert.equal(existsSync(join(runRoot, 'console.json')), false);
});
