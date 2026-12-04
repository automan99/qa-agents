import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface RunEvent {
  timestamp: string;
  event: string;
  phase: string;
  agent?: string;
  module?: string;
  status?: string;
  message?: string;
  artifact?: string;
  [key: string]: unknown;
}

function auditPath(runDir: string): string {
  return join(runDir, 'logs', 'audit.jsonl');
}

function parseLines(text: string): RunEvent[] {
  const events: RunEvent[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const event: unknown = JSON.parse(trimmed);
      if (event && typeof event === 'object') {
        events.push(event as RunEvent);
      }
    } catch {
      continue;
    }
  }
  return events;
}

export async function readEventsAfter(
  runDir: string,
  offset: number,
): Promise<{ events: RunEvent[]; nextOffset: number }> {
  let buffer: Buffer;
  try {
    buffer = await readFile(auditPath(runDir));
  } catch {
    return { events: [], nextOffset: Math.max(0, offset) };
  }
  const start = Math.min(Math.max(0, offset), buffer.length);
  const slice = buffer.subarray(start);
  const lastNewline = slice.lastIndexOf(0x0a);
  if (lastNewline === -1) {
    return { events: [], nextOffset: start };
  }
  return {
    events: parseLines(slice.subarray(0, lastNewline + 1).toString('utf8')),
    nextOffset: start + lastNewline + 1,
  };
}

export async function readLogs(
  runDir: string,
  options: { phase?: string; limit?: number } = {},
): Promise<RunEvent[]> {
  let text: string;
  try {
    text = await readFile(auditPath(runDir), 'utf8');
  } catch {
    return [];
  }
  const events = parseLines(text);
  const filtered = options.phase
    ? events.filter((event) => event.phase === options.phase)
    : events;
  return filtered.slice(-(options.limit ?? 200));
}

export function formatSse(events: RunEvent[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

export async function* eventStream(
  runDir: string,
  signal: AbortSignal,
  intervalMs = 1000,
): AsyncGenerator<RunEvent[]> {
  let offset = 0;
  while (!signal.aborted) {
    const { events, nextOffset } = await readEventsAfter(runDir, offset);
    offset = nextOffset;
    if (events.length > 0) {
      yield events;
    }
    await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const onAbort = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, intervalMs);
      signal.addEventListener('abort', onAbort);
    });
  }
}
