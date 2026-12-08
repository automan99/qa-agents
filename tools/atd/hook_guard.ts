/** 把 ATD 运行/基线路径限制在允许列表内的 pre-tool-use 防护。
 *
 * 从 stdin 读取一份 hook payload，并输出宿主特定的决策。未设置
 * `ATD_ALLOWED_ROOTS` 时，防护放行一切，以保证本地直接使用不受影响。
 *
 * Claude Code payload：`{"tool_name": ..., "tool_input": {...}}`。
 * DSH payload 采用相同形状；未知宿主形状一律放行。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { isDict } from './common.js';
import { checkPath } from './security.js';

export const PATH_FLAGS = new Set([
  '--run-dir',
  '--baseline-dir',
  '--baseline',
  '--root',
  '--out',
  '--artifact',
  '--report',
]);

export const DIRECT_PATH_KEYS = [
  'file_path',
  'path',
  'notebook_path',
  'target_file',
] as const;

/** 宿主原生提问工具：不写 `decisions/`，控制台看不到、也无法回答。 */
const NATIVE_QUESTION_TOOLS = new Set(['AskUserQuestion']);

/** 显式允许在 ATD 工作区内恢复原生提问的逃生开关。 */
export const ALLOW_NATIVE_QUESTIONS_ENV = 'ATD_ALLOW_NATIVE_QUESTIONS';

const NATIVE_QUESTION_DENY_REASON =
  'ATD 工作区内禁止使用宿主原生提问：它不会写入 decisions/，控制台看不到也无法回答。' +
  '请改用 ask-decision 创建决策记录（需要自由填写时加 --allow-custom），再从控制台或会话回答；' +
  `确需原生提问时设置 ${ALLOW_NATIVE_QUESTIONS_ENV}=1。`;

/** shlex.split 的错误（Python 抛 ValueError）。 */
export class ShlexError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValueError';
  }
}

/**
 * 复刻 `shlex.split(command)`（posix=True, comments=False）的最小分词器。
 *
 * - 未加引号：反斜杠转义下一个字符；空白分隔 token。
 * - 单引号：原样保留，直到闭合单引号。
 * - 双引号：仅 `\"` 与 `\\` 被反转义，其余反斜杠保留。
 * - 未闭合引号 / 末尾孤立反斜杠抛 `ShlexError`（对应 Python 的 ValueError）。
 */
export function shlexSplit(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: "'" | '"' | null = null;
  let index = 0;

  while (index < command.length) {
    const ch = command[index];
    if (quote === null) {
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        if (inToken) {
          tokens.push(current);
          current = '';
          inToken = false;
        }
        index += 1;
        continue;
      }
      if (ch === "'") {
        quote = "'";
        inToken = true;
        index += 1;
        continue;
      }
      if (ch === '"') {
        quote = '"';
        inToken = true;
        index += 1;
        continue;
      }
      if (ch === '\\') {
        if (index + 1 >= command.length) {
          throw new ShlexError('No escaped character');
        }
        current += command[index + 1];
        inToken = true;
        index += 2;
        continue;
      }
      current += ch;
      inToken = true;
      index += 1;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
        index += 1;
        continue;
      }
      current += ch;
      index += 1;
      continue;
    }
    // 双引号
    if (ch === '"') {
      quote = null;
      index += 1;
      continue;
    }
    if (ch === '\\') {
      if (index + 1 >= command.length) {
        throw new ShlexError('No escaped character');
      }
      const next = command[index + 1];
      if (next === '"' || next === '\\') {
        current += next;
        index += 2;
        continue;
      }
      current += '\\';
      index += 1;
      continue;
    }
    current += ch;
    index += 1;
  }

  if (quote !== null) {
    throw new ShlexError('No closing quotation');
  }
  if (inToken) {
    tokens.push(current);
  }
  return tokens;
}

export function looksLikeAtdPath(value: string): boolean {
  const parts = value.split('/').filter((part) => part.length > 0);
  return (
    parts.includes('.atd') ||
    parts.some(
      (part) => (part === 'runs' || part === 'baselines') && parts.includes('.atd'),
    )
  );
}

export function bashPaths(command: string): string[] {
  let tokens: string[];
  try {
    tokens = shlexSplit(command);
  } catch {
    tokens = command.split(/\s+/).filter((token) => token.length > 0);
  }
  const paths: string[] = [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (PATH_FLAGS.has(token) && index + 1 < tokens.length) {
      paths.push(tokens[index + 1]);
      index += 2;
      continue;
    }
    const equals = token.indexOf('=');
    if (equals !== -1 && PATH_FLAGS.has(token.slice(0, equals))) {
      paths.push(token.slice(equals + 1));
    }
    index += 1;
  }
  return paths;
}

export function candidatePaths(
  toolName: string,
  toolInput: unknown,
): string[] {
  if (!isDict(toolInput)) return [];
  if (toolName === 'Bash') {
    const command = toolInput['command'];
    return typeof command === 'string' ? bashPaths(command) : [];
  }
  const paths: string[] = [];
  for (const key of DIRECT_PATH_KEYS) {
    const value = toolInput[key];
    if (typeof value === 'string' && looksLikeAtdPath(value)) {
      paths.push(value);
    }
  }
  return paths;
}

function envFlagEnabled(env: NodeJS.ProcessEnv, name: string): boolean {
  return ['1', 'true', 'yes', 'on'].includes(
    (env[name] ?? '').trim().toLowerCase(),
  );
}

/** 从给定目录向上查找真实 ATD 工作区（`<dir>/.atd/projects`）。 */
export function findAtdWorkspace(start: string): string | null {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, '.atd', 'projects'))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

export interface GuardOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export function evaluateToolInput(
  toolName: string,
  toolInput: unknown,
  options: GuardOptions = {},
): { decision: string; reason: string } {
  const env = options.env ?? process.env;
  if (
    NATIVE_QUESTION_TOOLS.has(toolName) &&
    !envFlagEnabled(env, ALLOW_NATIVE_QUESTIONS_ENV) &&
    findAtdWorkspace(options.cwd ?? process.cwd())
  ) {
    return { decision: 'deny', reason: NATIVE_QUESTION_DENY_REASON };
  }
  const errors: string[] = [];
  for (const path of candidatePaths(toolName, toolInput)) {
    errors.push(...checkPath(path, '工具路径'));
  }
  if (errors.length > 0) {
    return { decision: 'deny', reason: errors.join('; ') };
  }
  return { decision: 'allow', reason: '' };
}

export function main(argv: string[] = process.argv.slice(2)): number {
  let host = 'claude-code';
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '-h' || arg === '--help') {
      process.stdout.write(
        'usage: hook_guard [-h] [--host {claude-code,dsh}]\n\n' +
          'ATD 工具输入的 pre-tool-use 路径守卫\n',
      );
      return 0;
    }
    if (arg === '--host') {
      if (index + 1 >= argv.length) {
        process.stderr.write('hook_guard: error: 缺少 --host 的值\n');
        return 2;
      }
      host = argv[index + 1];
      index += 1;
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
    } else {
      process.stderr.write(`hook_guard: error: 未知参数 ${arg}\n`);
      return 2;
    }
  }
  if (host !== 'claude-code' && host !== 'dsh') {
    process.stderr.write(
      `hook_guard: error: argument --host: invalid choice: ${host}\n`,
    );
    return 2;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    process.stdout.write('{}\n');
    return 0;
  }
  const row = isDict(payload) ? payload : {};
  const toolName = String(row['tool_name'] || row['tool'] || '');
  const toolInput =
    row['tool_input'] || row['input'] || row['args'] || {};
  const cwd = typeof row['cwd'] === 'string' ? row['cwd'] : process.cwd();

  const result = evaluateToolInput(toolName, toolInput, { cwd });
  if (result.decision === 'deny') {
    if (host === 'claude-code') {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: result.reason,
          },
        }) + '\n',
      );
    } else {
      process.stdout.write(
        JSON.stringify({ decision: 'deny', reason: result.reason }) + '\n',
      );
    }
    return 0;
  }
  process.stdout.write('{}\n');
  return 0;
}

/* 与 Python 模块同名的 snake_case 别名。 */
export const candidate_paths = candidatePaths;
export const evaluate_tool_input = evaluateToolInput;
export const _bash_paths = bashPaths;
export const _looks_like_atd_path = looksLikeAtdPath;

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  process.exitCode = main();
}
