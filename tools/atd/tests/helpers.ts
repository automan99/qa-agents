import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

delete process.env.CLAUDE_CODE_MESSAGING_SOCKET;
delete process.env.CLAUDE_CODE_MESSAGING_TOKEN;
delete process.env.ATD_DECISION_NOTIFY;
delete process.env.ATD_REVIEW_NOTIFY;

const execFileAsync = promisify(execFile);

/** 仓库根目录（tests/ 上退三级）。 */
export function repoRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

export function repoPath(...parts: string[]): string {
  return join(repoRoot(), ...parts);
}

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

async function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
): Promise<CommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      cwd: options.cwd ?? repoRoot(),
      env: { ...process.env, ...options.env },
      maxBuffer: 64 * 1024 * 1024,
      timeout: options.timeout ?? 120_000,
    });
    return { status: 0, stdout, stderr };
  } catch (error) {
    const failure = error as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    return {
      status: typeof failure.code === 'number' ? failure.code : 1,
      stdout: String(failure.stdout ?? ''),
      stderr: String(failure.stderr ?? failure.message ?? error),
    };
  }
}

/** 以子进程方式运行 TypeScript CLI（等价于 Python 测试里的 sys.executable + cli.py）。 */
export function runCli(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
): Promise<CommandResult> {
  return run(
    process.execPath,
    ['--import', 'tsx', repoPath('tools', 'atd', 'cli.ts'), ...args],
    options,
  );
}

/** 运行任意 TS/MJS 入口脚本。 */
export function runScript(
  script: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
): Promise<CommandResult> {
  return run(
    process.execPath,
    ['--import', 'tsx', resolve(repoRoot(), script), ...args],
    options,
  );
}

export interface TempDirHandle {
  path: string;
  dispose: () => Promise<void>;
}

/** 创建临时目录；测试结束时自动清理。 */
export async function tempDir(t: {
  after: (fn: () => void | Promise<void>) => void;
}): Promise<TempDirHandle> {
  const path = await mkdtemp(join(tmpdir(), 'atd-'));
  const dispose = async (): Promise<void> => {
    await rm(path, { recursive: true, force: true });
  };
  t.after(dispose);
  return { path, dispose };
}

export async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
}
