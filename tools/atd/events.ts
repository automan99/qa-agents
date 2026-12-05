/** 为运行生成结构化进度事件。 */
import { appendEvent } from './audit.js';

export const EVENT_KINDS: ReadonlySet<string> = new Set([
  'phase_started',
  'phase_finished',
  'module_started',
  'module_finished',
  'gate_evaluated',
  'artifact_written',
  'decision_required',
  'decision_resolved',
]);

export interface EmitEventOptions {
  phase: string;
  agent?: string | null;
  module?: string | null;
  status?: string | null;
  message?: string | null;
  artifact?: string | null;
  decision_id?: string | null;
  kind?: string | null;
  via?: string | null;
}

export function emitEvent(
  runDir: string,
  event: string,
  options: EmitEventOptions,
): Record<string, unknown> {
  if (!EVENT_KINDS.has(event)) {
    throw new Error(`未知事件类型：${event}`);
  }
  const record: Record<string, unknown> = {
    event,
    phase: options.phase,
  };
  const optional: Array<[string, unknown]> = [
    ['agent', options.agent],
    ['module', options.module],
    ['status', options.status],
    ['message', options.message],
    ['artifact', options.artifact],
    ['decision_id', options.decision_id],
    ['kind', options.kind],
    ['via', options.via],
  ];
  for (const [key, value] of optional) {
    if (value !== undefined && value !== null) {
      record[key] = value;
    }
  }
  return appendEvent(runDir, record);
}
