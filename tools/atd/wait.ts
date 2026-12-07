/** 只读等待运行事件、决策或门禁状态，供本机 Agent 后台任务使用。 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { listDecisions } from './decisions.js';

export type WaitResult =
  | { status: 'matched'; event: Record<string, unknown> }
  | { status: 'timeout' };

export type WaitGateResult =
  | { status: 'matched'; gate: Record<string, unknown> }
  | { status: 'timeout' };

export type WaitDecisionsResult =
  | {
      status: 'resolved';
      decisions: Array<{ decision_id: string; status: string }>;
    }
  | { status: 'timeout' };

export interface WaitForDecisionsOptions {
  runDir: string;
  ids: string[];
  timeoutMs: number;
  pollMs?: number;
}

function readStatuses(runDir: string): Map<string, string> {
  return new Map(
    listDecisions(runDir, { status: 'all' }).items.map((item) => [
      item.decision_id,
      item.status,
    ]),
  );
}

function collectStatuses(
  ids: string[],
  statuses: Map<string, string>,
): Array<{ decision_id: string; status: string }> {
  return ids.map((id) => ({
    decision_id: id,
    status: statuses.get(id) ?? 'open',
  }));
}

export async function waitForDecisions(
  options: WaitForDecisionsOptions,
): Promise<WaitDecisionsResult> {
  const ids = [...new Set(options.ids)];
  if (ids.length === 0) {
    throw new Error('至少需要一个决策 ID');
  }
  const pollMs = options.pollMs ?? 1000;
  const deadline = Date.now() + options.timeoutMs;

  const initial = readStatuses(options.runDir);
  const missing = ids.filter((id) => !initial.has(id));
  if (missing.length > 0) {
    throw new Error(`未知决策：${missing.join(', ')}`);
  }

  const resolved = (items: Array<{ status: string }>): boolean =>
    items.every((item) => item.status !== 'open');
  let items = collectStatuses(ids, initial);
  if (resolved(items)) {
    return { status: 'resolved', decisions: items };
  }

  while (Date.now() < deadline) {
    await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())));
    items = collectStatuses(ids, readStatuses(options.runDir));
    if (resolved(items)) {
      return { status: 'resolved', decisions: items };
    }
  }
  return { status: 'timeout' };
}

export interface WaitForEventOptions {
  runDir: string;
  event: string;
  waiverId?: string;
  timeoutMs: number;
  pollMs?: number;
}

export interface WaitForGateOptions {
  runDir: string;
  gate: string;
  expect: string;
  timeoutMs: number;
  pollMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function readJson(path: string): Record<string, unknown> | null {
  const text = readText(path);
  if (text === null) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseLines(text: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) {
      continue;
    }
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value === 'object' && value !== null) {
        events.push(value as Record<string, unknown>);
      }
    } catch {
      // Ignore partial or malformed lines.
    }
  }
  return events;
}

function eventMatches(
  event: Record<string, unknown>,
  name: string,
  waiverId: string | undefined,
): boolean {
  if (event.event !== name) {
    return false;
  }
  if (!waiverId) {
    return true;
  }
  const ids = event.waiver_ids;
  if (
    Array.isArray(ids) &&
    ids.some((id) => String(id) === waiverId)
  ) {
    return true;
  }
  return String(event.waiver_id ?? '') === waiverId;
}

export async function waitForEvent(
  options: WaitForEventOptions,
): Promise<WaitResult> {
  const path = join(options.runDir, 'logs', 'audit.jsonl');
  const pollMs = options.pollMs ?? 1000;
  const deadline = Date.now() + options.timeoutMs;

  // Scan existing events first so an already-approved waiver returns at once.
  const initial = readText(path);
  let offset = 0;
  if (initial !== null) {
    for (const event of parseLines(initial)) {
      if (eventMatches(event, options.event, options.waiverId)) {
        return { status: 'matched', event };
      }
    }
    offset = Buffer.byteLength(initial, 'utf8');
  }

  while (Date.now() < deadline) {
    await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())));
    const text = readText(path);
    if (text === null) {
      continue;
    }
    const buffer = Buffer.from(text, 'utf8');
    if (buffer.length <= offset) {
      continue;
    }
    const slice = buffer.subarray(offset).toString('utf8');
    const lastNewline = slice.lastIndexOf('\n');
    if (lastNewline < 0) {
      continue;
    }
    const complete = slice.slice(0, lastNewline + 1);
    offset += Buffer.byteLength(complete, 'utf8');
    for (const event of parseLines(complete)) {
      if (eventMatches(event, options.event, options.waiverId)) {
        return { status: 'matched', event };
      }
    }
  }
  return { status: 'timeout' };
}

export async function waitForGate(
  options: WaitForGateOptions,
): Promise<WaitGateResult> {
  const path = join(options.runDir, 'gates', `${options.gate}.json`);
  const pollMs = options.pollMs ?? 1000;
  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    const gate = readJson(path);
    if (gate !== null && gate.status === options.expect) {
      return { status: 'matched', gate };
    }
    if (Date.now() >= deadline) {
      return { status: 'timeout' };
    }
    await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())));
  }
}
