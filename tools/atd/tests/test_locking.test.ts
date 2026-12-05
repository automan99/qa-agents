import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

import {
  recoverLifecycle,
  sealArtifact,
  transitionArtifactInRun,
  verifyLifecycle,
} from '../lifecycle.js';
import { LockTimeout, runLock } from '../locking.js';
import { repoPath, tempDir } from './helpers.js';

const HASH = 'sha256:' + '0'.repeat(64);

function artifact(artifactId: string): Record<string, unknown> {
  return {
    artifact_id: artifactId,
    artifact_type: 'conflict_ir',
    schema_version: '1.0',
    project_id: 'P1',
    task_id: 'T1',
    source_refs: [{ document: 'PRD-1@v1' }],
    created_by: 'test',
    created_at: '2026-12-04T10:00:00Z',
    version: 1,
    content_hash: HASH,
    status: 'draft',
    quality_status: 'pending',
    lineage: [],
    supersedes: null,
    conflicts: [],
  };
}

function writeRun(runDir: string): void {
  mkdirSync(join(runDir, 'artifacts'), { recursive: true });
  mkdirSync(join(runDir, 'gates'));
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      run_id: 'R1',
      project_id: 'P1',
      task_id: 'R1',
      dag: 'first-design',
      artifacts: [],
      gates: {},
    }),
    'utf8',
  );
}

const WORKER_SOURCE = `
import { parentPort, workerData } from 'node:worker_threads';

const { runLock } = await import(workerData.lockingUrl);

if (workerData.mode === 'hold') {
  const control = new Int32Array(workerData.sab);
  runLock(
    workerData.runDir,
    () => {
      Atomics.store(control, 0, 1);
      Atomics.notify(control, 0);
      Atomics.wait(control, 1, 0, 10000);
    },
    { timeout: 5, poll: 0.01 },
  );
  parentPort.postMessage({ ok: true });
} else if (workerData.mode === 'transition') {
  const { transitionArtifactInRun } = await import(workerData.lifecycleUrl);
  const barrier = new Int32Array(workerData.sab);
  Atomics.add(barrier, 0, 1);
  Atomics.notify(barrier, 0);
  while (Atomics.load(barrier, 0) < 2) {
    Atomics.wait(barrier, 0, Atomics.load(barrier, 0), 5000);
  }
  try {
    transitionArtifactInRun(workerData.runDir, workerData.artifactPath, 'validating');
    parentPort.postMessage({ ok: true });
  } catch (error) {
    parentPort.postMessage({ ok: false, error: String(error) });
  }
}
`;

async function writeWorker(directory: string): Promise<string> {
  const path = join(directory, 'locking-worker.mjs');
  writeFileSync(path, WORKER_SOURCE, 'utf8');
  return path;
}

function waitMessage(worker: Worker, timeout = 10_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('worker 超时')), timeout);
    worker.once('message', (message: Record<string, unknown>) => {
      clearTimeout(timer);
      resolve(message);
    });
    worker.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function waitForValue(
  sab: SharedArrayBuffer,
  index: number,
  value: number,
  timeout = 5000,
): void {
  const array = new Int32Array(sab);
  const deadline = Date.now() + timeout;
  for (;;) {
    if (Atomics.load(array, index) === value) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`等待条件超时：[${index}]`);
    Atomics.wait(array, index, Atomics.load(array, index), remaining);
  }
}

test('lock blocks second holder', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  mkdirSync(runDir);
  const workerPath = await writeWorker(dir.path);
  const sab = new SharedArrayBuffer(8);
  const worker = new Worker(workerPath, {
    workerData: {
      mode: 'hold',
      runDir,
      lockingUrl: pathToFileURL(repoPath('tools', 'atd', 'locking.ts')).href,
      sab,
    },
    execArgv: ['--import', 'tsx'],
  });
  try {
    waitForValue(sab, 0, 1);
    assert.throws(
      () => runLock(runDir, () => undefined, { timeout: 0.2 }),
      LockTimeout,
    );
    const control = new Int32Array(sab);
    Atomics.store(control, 1, 1);
    Atomics.notify(control, 1);
    const message = await waitMessage(worker);
    assert.equal(message['ok'], true);
  } finally {
    await worker.terminate();
  }
});

test('concurrent transitions record both ledger entries', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const paths: string[] = [];
  for (const index of [1, 2]) {
    const path = join(runDir, 'artifacts', `conflict-${index}.json`);
    writeFileSync(path, JSON.stringify(artifact(`CF-IR-${index}`)), 'utf8');
    paths.push(path);
  }
  const workerPath = await writeWorker(dir.path);
  const sab = new SharedArrayBuffer(4);
  const workers = paths.map(
    (artifactPath) =>
      new Worker(workerPath, {
        workerData: {
          mode: 'transition',
          runDir,
          artifactPath,
          lockingUrl: pathToFileURL(repoPath('tools', 'atd', 'locking.ts')).href,
          lifecycleUrl: pathToFileURL(repoPath('tools', 'atd', 'lifecycle.ts')).href,
          sab,
        },
        execArgv: ['--import', 'tsx'],
      }),
  );
  try {
    const messages = await Promise.all(workers.map((worker) => waitMessage(worker)));
    const failures = messages.filter((message) => !message['ok']);
    assert.deepEqual(failures, []);
    const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as {
      artifacts: Array<{ artifact_id: string }>;
    };
    assert.deepEqual(
      new Set(run.artifacts.map((item) => item.artifact_id)),
      new Set(['CF-IR-1', 'CF-IR-2']),
    );
    for (const path of paths) {
      assert.equal((JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>)['status'], 'validating');
    }
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
});

test('recover lifecycle completes pending transaction', async (t) => {
  const dir = await tempDir(t);
  const runDir = join(dir.path, 'run');
  writeRun(runDir);
  const path = join(runDir, 'artifacts', 'conflict-1.json');
  const data = artifact('CF-IR-1');
  data['status'] = 'validating';
  sealArtifact(data);
  writeFileSync(path, JSON.stringify(data), 'utf8');
  const relative = path.slice(runDir.length).replace(/^\/+/, '').split('/').join('/');
  writeFileSync(
    join(runDir, '.lifecycle-tx.json'),
    JSON.stringify({
      artifact_path: relative,
      artifact_id: 'CF-IR-1',
      content_hash: data['content_hash'],
    }),
    'utf8',
  );

  const recovered = recoverLifecycle(runDir);
  assert.deepEqual(recovered, [relative]);
  assert.ok(!existsSync(join(runDir, '.lifecycle-tx.json')));
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as {
    artifacts: Array<{ artifact_id: string }>;
  };
  assert.equal(run.artifacts[0].artifact_id, 'CF-IR-1');
  assert.equal(verifyLifecycle(runDir)['status'], 'pass');
});
