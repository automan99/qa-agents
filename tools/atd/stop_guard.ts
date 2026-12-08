/** Claude Code Stop 钩子：本轮创建决策后必须启动后台 wait-for-decisions。
 *
 * 背景：控制台回答决策只写入 `decisions/*.json`，不会唤醒任何会话。正确做法是
 * 在 `ask-decision` 之后用宿主后台任务启动 `wait-for-decisions`，让等待进程在
 * 决策全部回答时退出，由宿主重新调用本会话。代理若在创建决策后直接结束回合，
 * 就会一直空等，直到用户手动回来发消息。
 *
 * 本钩子只检查当前回合：最后一个真实用户消息之后的 assistant 工具调用里，若
 * 出现过 `ask-decision`，则其后必须出现 `wait-for-decisions`（Bash 方式要求
 * `run_in_background: true`），否则阻止 Stop 并给出可执行的修复指令。
 *
 * `stop_hook_active` 为真时直接放行，避免与宿主形成阻塞循环。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface StopEvaluation {
  decision: 'allow' | 'block';
  reason: string;
}

const ALLOW: StopEvaluation = { decision: 'allow', reason: '' };

export const BLOCK_REASON =
  'ATD：本轮调用了 ask-decision 创建决策，但随后没有用后台任务启动 ' +
  'wait-for-decisions。控制台回答只会写入 decisions/，不会唤醒本会话。' +
  '请立即用 Bash 的 run_in_background=true 运行：' +
  'wait-for-decisions --run-dir <run> --ids <id1>,<id2> --timeout 3600 --json，' +
  '然后结束本轮；等待期间不要轮询 list-decisions。';

interface ToolEvent {
  ask: boolean;
  wait: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value)
  );
}

/** 真实用户消息（字符串或含 text 块）；tool_result 不算回合边界。 */
function isPromptEntry(entry: Record<string, unknown>): boolean {
  if (entry['type'] !== 'user') return false;
  if (entry['isSidechain'] === true) return false;
  const message = entry['message'];
  if (!isRecord(message)) return false;
  const content = message['content'];
  if (typeof content === 'string') return content.trim().length > 0;
  if (Array.isArray(content)) {
    return content.some(
      (block) => isRecord(block) && block['type'] === 'text',
    );
  }
  return false;
}

function turnToolEvents(transcript: string): ToolEvent[] {
  const entries: Record<string, unknown>[] = [];
  for (const raw of transcript.split('\n')) {
    if (!raw.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed)) entries.push(parsed);
    } catch {
      /* 跳过非 JSON 行 */
    }
  }

  let start = 0;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (isPromptEntry(entries[index])) {
      start = index + 1;
      break;
    }
  }

  const events: ToolEvent[] = [];
  for (let index = start; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry['isSidechain'] === true) continue;
    if (entry['type'] !== 'assistant') continue;
    const message = entry['message'];
    if (!isRecord(message)) continue;
    const content = message['content'];
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!isRecord(block) || block['type'] !== 'tool_use') continue;
      const name = typeof block['name'] === 'string' ? block['name'] : '';
      const input = isRecord(block['input']) ? block['input'] : {};
      const command =
        typeof input['command'] === 'string' ? input['command'] : '';
      const ask =
        command.includes('ask-decision') || name.includes('ask_decision');
      const commandWait =
        command.includes('wait-for-decisions') ||
        command.includes('wait_for_decisions');
      const wait =
        name.includes('wait_for_decisions') ||
        (commandWait && input['run_in_background'] === true);
      if (ask || wait) events.push({ ask, wait });
    }
  }
  return events;
}

/** 判断当前回合是否漏掉了决策等待。 */
export function evaluateTurn(transcript: string): StopEvaluation {
  const events = turnToolEvents(transcript);
  let lastAsk = -1;
  for (let index = 0; index < events.length; index += 1) {
    if (events[index].ask) lastAsk = index;
  }
  if (lastAsk === -1) return ALLOW;
  for (let index = lastAsk + 1; index < events.length; index += 1) {
    if (events[index].wait) return ALLOW;
  }
  return { decision: 'block', reason: BLOCK_REASON };
}

export function evaluateStop(
  payload: Record<string, unknown>,
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): StopEvaluation {
  const active = payload['stop_hook_active'];
  if (active === true || active === 'true') return ALLOW;
  const transcriptPath = payload['transcript_path'];
  if (typeof transcriptPath !== 'string' || transcriptPath.length === 0) {
    return ALLOW;
  }
  let transcript: string;
  try {
    transcript = read(transcriptPath);
  } catch {
    return ALLOW;
  }
  return evaluateTurn(transcript);
}

export function main(): number {
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(0, 'utf8'));
    if (isRecord(parsed)) payload = parsed;
  } catch {
    /* 无 payload 时放行 */
  }
  const result = evaluateStop(payload);
  process.stdout.write(
    result.decision === 'block'
      ? JSON.stringify({ decision: 'block', reason: result.reason }) + '\n'
      : '{}\n',
  );
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  process.exitCode = main();
}
