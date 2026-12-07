import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadConfig } from '../src/config.js';
import {
  GateWatcher,
  gateWatcherMarkerPath,
} from '../src/gateWatcher.js';
import type {
  GateCheckResult,
  WaiverToolInvoker,
} from '../src/toolPlane.js';
import { TOKEN } from './helpers.js';

interface SpyState {
  gateResult: GateCheckResult;
  failCoverage: Error | null;
  coverageCalls: string[];
  gateCalls: string[];
}

function spy(): {
  invoke: WaiverToolInvoker;
  state: SpyState;
} {
  const state: SpyState = {
    gateResult: {
      gate: 'G4',
      status: 'pass',
      blockers: [],
      warnings: [],
    },
    failCoverage: null,
    coverageCalls: [],
    gateCalls: [],
  };
  const invoke: WaiverToolInvoker = {
    async approveWaiver() {
      return { waivers: [] };
    },
    async checkCoverage(runDir) {
      state.coverageCalls.push(runDir);
      if (state.failCoverage) {
        throw state.failCoverage;
      }
      return { summary: {}, metrics: {}, gaps: [] };
    },
    async checkGate(_runDir, gate) {
      state.gateCalls.push(gate);
      return state.gateResult;
    },
  };
  return { invoke, state };
}

async function fixture(
  t: { after: (fn: () => void | Promise<void>) => void },
  options: { now?: () => number; ttlMs?: number } = {},
): Promise<{
  runDir: string;
  stateDir: string;
  watcher: GateWatcher;
  state: SpyState;
}> {
  const root = await mkdtemp(join(tmpdir(), 'atd-gate-watcher-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runDir = join(root, 'run');
  await mkdir(join(runDir, 'artifacts'), { recursive: true });
  const stateDir = join(root, 'state');
  const s = spy();
  const watcher = new GateWatcher({
    config: loadConfig({ token: TOKEN, stateDir }),
    invoke: s.invoke,
    ttlMs: options.ttlMs ?? 60_000,
    intervalMs: 1000,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return { runDir, stateDir, watcher, state: s.state };
}

test('reruns G4 when review-report.json changes', async (t) => {
  const { runDir, watcher, state } = await fixture(t);
  await writeFile(
    join(runDir, 'artifacts', 'review-report.json'),
    '{"version":1}',
  );
  await watcher.register(runDir);
  await writeFile(
    join(runDir, 'artifacts', 'review-report.json'),
    '{"version":2}',
  );
  await watcher.tick();
  assert.equal(state.coverageCalls.length, 1);
  assert.equal(state.gateCalls.length, 1);
});

test('stops after G4 passes', async (t) => {
  const { runDir, stateDir, watcher } = await fixture(t);
  await writeFile(
    join(runDir, 'artifacts', 'review-report.json'),
    '{"version":1}',
  );
  await watcher.register(runDir);
  await writeFile(
    join(runDir, 'artifacts', 'review-report.json'),
    '{"version":2}',
  );
  await watcher.tick();
  assert.equal(
    existsSync(gateWatcherMarkerPath(stateDir, runDir)),
    false,
  );
});

test('expires after ttl', async (t) => {
  let now = 1_000;
  const { runDir, stateDir, watcher } = await fixture(t, {
    now: () => now,
    ttlMs: 100,
  });
  await watcher.register(runDir);
  now += 101;
  await watcher.tick();
  assert.equal(
    existsSync(gateWatcherMarkerPath(stateDir, runDir)),
    false,
  );
});

test('resumes from persisted markers', async (t) => {
  const { runDir, stateDir, watcher } = await fixture(t);
  await writeFile(
    join(runDir, 'artifacts', 'review-report.json'),
    '{"version":1}',
  );
  await watcher.register(runDir);
  await writeFile(
    join(runDir, 'artifacts', 'review-report.json'),
    '{"version":2}',
  );

  const resumedSpy = spy();
  const resumed = new GateWatcher({
    config: loadConfig({ token: TOKEN, stateDir }),
    invoke: resumedSpy.invoke,
    intervalMs: 1000,
  });
  await resumed.tick();
  assert.equal(resumedSpy.state.coverageCalls.length, 1);
});

test('keeps the marker and waits for the next A8 refresh when coverage fails', async (t) => {
  const { runDir, stateDir, watcher, state } = await fixture(t);
  await writeFile(
    join(runDir, 'artifacts', 'review-report.json'),
    '{"version":1}',
  );
  await watcher.register(runDir);
  await writeFile(
    join(runDir, 'artifacts', 'review-report.json'),
    '{"version":2}',
  );
  state.failCoverage = new Error('coverage down');
  await watcher.tick();
  assert.equal(state.coverageCalls.length, 1);
  assert.equal(
    existsSync(gateWatcherMarkerPath(stateDir, runDir)),
    true,
  );

  state.failCoverage = null;
  await watcher.tick();
  assert.equal(state.coverageCalls.length, 1);

  await writeFile(
    join(runDir, 'artifacts', 'review-report.json'),
    '{"version":3}',
  );
  await watcher.tick();
  assert.equal(state.coverageCalls.length, 2);
  assert.equal(
    existsSync(gateWatcherMarkerPath(stateDir, runDir)),
    false,
  );
});
