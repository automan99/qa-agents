import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadConfig } from '../src/config.js';
import {
  buildToolEnv,
  createWaiverToolInvoker,
} from '../src/toolPlane.js';
import { TOKEN } from './helpers.js';

const FAKE_CLI = `
const fs = require('node:fs');
const command = process.argv[2];
const key = process.env.ATD_LEDGER_KEY ?? null;
if (process.env.ATD_FAKE_LOG) {
  fs.appendFileSync(process.env.ATD_FAKE_LOG, command + ':' + String(key) + '\\n');
}
const output = command === 'approve-waiver'
  ? { waivers: ['WVR-1'] }
  : command === 'check-coverage'
    ? { summary: {}, metrics: {}, gaps: [] }
    : { gate: 'G4', status: 'fail', blockers: ['stale'], warnings: [] };
process.stdout.write(JSON.stringify(output) + '\\n');
process.exit(command === 'check-gate' ? 1 : 0);
`;

test('buildToolEnv strips ATD_LEDGER_KEY by default', () => {
  const previous = process.env.ATD_LEDGER_KEY;
  process.env.ATD_LEDGER_KEY = 'secret';
  try {
    assert.equal(buildToolEnv(false).ATD_LEDGER_KEY, undefined);
    assert.equal(buildToolEnv(true).ATD_LEDGER_KEY, 'secret');
  } finally {
    if (previous === undefined) delete process.env.ATD_LEDGER_KEY;
    else process.env.ATD_LEDGER_KEY = previous;
  }
});

test('waiver invoker injects the ledger key only into signing and gates', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'atd-toolplane-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'tools', 'atd'), { recursive: true });
  await writeFile(join(root, 'tools', 'atd', 'cli.js'), FAKE_CLI, 'utf8');
  const log = join(root, 'keys.log');

  const previousKey = process.env.ATD_LEDGER_KEY;
  const previousLog = process.env.ATD_FAKE_LOG;
  process.env.ATD_LEDGER_KEY = 'secret';
  process.env.ATD_FAKE_LOG = log;
  try {
    const invoker = createWaiverToolInvoker(
      loadConfig({ pluginRoot: root, token: TOKEN }),
    );
    assert.deepEqual(
      await invoker.approveWaiver('/run', '/run/input.json', 'tp:1'),
      { waivers: ['WVR-1'] },
    );
    await invoker.checkCoverage('/run');
    const gate = await invoker.checkGate('/run', 'G4');
    assert.equal(gate.status, 'fail');
    assert.deepEqual(gate.blockers, ['stale']);

    const lines = (await readFile(log, 'utf8')).trim().split('\n');
    assert.deepEqual(lines, [
      'approve-waiver:secret',
      'check-coverage:secret',
      'check-gate:secret',
    ]);
  } finally {
    if (previousKey === undefined) delete process.env.ATD_LEDGER_KEY;
    else process.env.ATD_LEDGER_KEY = previousKey;
    if (previousLog === undefined) delete process.env.ATD_FAKE_LOG;
    else process.env.ATD_FAKE_LOG = previousLog;
  }
});
