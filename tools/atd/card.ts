/** 从运行状态生成对话进度卡。 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { isDict } from './common.js';
import { buildRunStatus } from './status.js';

type JsonObject = Record<string, unknown>;

export const GATE_PHASES: Record<string, string> = {
  G1: 'A1',
  G2: 'A3',
  G3: 'A5',
  G4: 'A8',
  G5: 'A9',
  'C-G1': 'C2',
  'C-G4': 'C6',
};

export const GATE_ORDER: Record<string, string[]> = {
  'first-design': ['G1', 'G2', 'G3', 'G4', 'G5'],
  change: ['C-G1', 'C-G4'],
};

export const SYMBOLS: Record<string, string> = {
  pass: '✓',
  fail: '✗',
  running: '进行中',
  pending: '待定',
};

function ancestor(path: string, count: number): string | null {
  let current = path;
  for (let index = 0; index < count; index += 1) {
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return current;
}

/** 读取 <root>/console.json；缺失或损坏返回 None。 */
export function loadConsoleInfo(runDir: string): { port: number; token: string } | null {
  const root = ancestor(runDir, 4);
  if (root === null) return null;
  const path = join(root, 'console.json');
  if (!existsSync(path)) return null;
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  if (!isDict(data)) return null;
  const port = data['port'];
  const token = data['token'];
  if (!Number.isInteger(port) || typeof token !== 'string' || !token) {
    return null;
  }
  return { port: port as number, token };
}

function gateStatus(
  gate: string,
  recorded: unknown,
  phases: JsonObject,
): string {
  if (recorded === 'pass' || recorded === 'passed') return 'pass';
  if (recorded === 'fail' || recorded === 'failed') return 'fail';
  const phase = GATE_PHASES[gate];
  if (phase) {
    const info = phases[phase];
    if (isDict(info) && info['status'] === 'running') return 'running';
  }
  return 'pending';
}

export function buildRunCard(
  runDir: string,
  consoleInfo: { port: number; token: string } | null = null,
): JsonObject {
  const status = buildRunStatus(runDir);
  const dag = typeof status['dag'] === 'string' && status['dag']
    ? (status['dag'] as string)
    : 'first-design';
  const order = GATE_ORDER[dag] ?? GATE_ORDER['first-design'];
  const phases = isDict(status['phases']) ? status['phases'] : {};
  const recorded = isDict(status['gates']) ? status['gates'] : {};
  const gates: JsonObject = {};
  for (const gate of order) {
    gates[gate] = gateStatus(gate, recorded[gate], phases);
  }
  const progress = isDict(status['progress']) ? status['progress'] : {};
  const decisions = Array.isArray(status['decisions'])
    ? (status['decisions'] as Array<Record<string, unknown>>)
    : [];
  const hasStructured = decisions.length > 0;
  const openCount = decisions.filter((item) => item['status'] === 'open').length;
  const pendingLegacy = Array.isArray(status['pending_decisions'])
    ? status['pending_decisions'].length
    : 0;
  const pendingCount = hasStructured ? openCount : pendingLegacy;
  const pendingReviewCount = Array.isArray(status['pending_reviews'])
    ? status['pending_reviews'].length
    : 0;
  const info: { port?: number; token?: string } = consoleInfo ?? {};
  let consoleUrl: string | null = null;
  if (info.port && info.token) {
    consoleUrl =
      `http://127.0.0.1:${info.port}/runs/` +
      `${String(status['project_id'])}/${String(status['run_id'])}?token=${info.token}`;
  }
  return {
    run_id: status['run_id'],
    project_id: status['project_id'],
    dag,
    phase: 'current_phase' in status ? status['current_phase'] : null,
    modules_finished: progress['finished_modules'] ?? 0,
    modules_total: progress['total_modules'] ?? 0,
    pending_decisions: pendingCount,
    pending_reviews: pendingReviewCount,
    gates,
    console_url: consoleUrl,
  };
}

export function renderRunCard(card: JsonObject): string {
  const phase = card['phase'] || '无活动阶段';
  const gates = isDict(card['gates']) ? card['gates'] : {};
  const gateLine = Object.entries(gates)
    .map(([gate, status]) => {
      const symbol = SYMBOLS[String(status)] ?? String(status);
      return `${gate} ${symbol}`;
    })
    .join(' · ');
  let link: string;
  if (card['console_url']) {
    link =
      `控制台：${String(card['console_url'])}` +
      '（或运行 `/atd-test-design:console`）';
  } else {
    link = '控制台未启动，运行 `/atd-test-design:console` 打开。';
  }
  return [
    `**${String(card['run_id'])} · ${String(phase)}** — 模块 ` +
      `${String(card['modules_finished'])}/${String(card['modules_total'])}，` +
      `待决策 ${String(card['pending_decisions'])}，` +
      `待评审 ${String(card['pending_reviews'] ?? 0)}`,
    gateLine,
    link,
  ].join('\n');
}
