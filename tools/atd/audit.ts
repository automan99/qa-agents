/** 为运行生成标准 JSONL 审计事件。 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { pyJsonDumps, utcNow } from './common.js';

type JsonObject = Record<string, unknown>;

function auditPath(runDir: string): string {
  return join(runDir, 'logs', 'audit.jsonl');
}

export function appendEvent(runDir: string, event: JsonObject): JsonObject {
  const path = auditPath(runDir);
  mkdirSync(dirname(path), { recursive: true });
  const record: JsonObject = { timestamp: utcNow(), ...event };
  appendFileSync(path, pyJsonDumps(record) + '\n', 'utf8');
  return record;
}

export function readEvents(runDir: string): JsonObject[] {
  const path = auditPath(runDir);
  if (!existsSync(path)) return [];
  const text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
  const events: JsonObject[] = [];
  for (const raw of text.split(/\r\n|\n|\r/)) {
    const line = raw.trim();
    if (!line) continue;
    try {
      const data: unknown = JSON.parse(line);
      if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
        events.push(data as JsonObject);
      }
    } catch {
      /* 跳过损坏的行 */
    }
  }
  return events;
}
