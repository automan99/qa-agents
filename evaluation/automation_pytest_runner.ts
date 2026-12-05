/**
 * 黄金参考的真实 pytest 执行器。
 *
 * 该模块是唯一允许启动 Python 的评估路径；`run_automation_golden.ts` 只在
 * `--execute` 时动态导入它，静态校验路径保持零进程。
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface PytestSummary {
  tests: number | null;
  failures: number | null;
  errors: number | null;
  skipped: number | null;
}

export interface ExecutionReport {
  python: string;
  command: string[];
  exit_code: number | null;
  summary: PytestSummary | null;
  output: string;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function numberAttr(tag: string, name: string): number | null {
  const match = new RegExp(`\\b${name}="(\\d+)"`).exec(tag);
  if (match === null) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function summaryFromJunit(xml: string): PytestSummary | null {
  const match = /<testsuite\b[^>]*>/.exec(xml);
  if (match === null) return null;
  const tag = match[0];
  return {
    tests: numberAttr(tag, 'tests'),
    failures: numberAttr(tag, 'failures'),
    errors: numberAttr(tag, 'errors'),
    skipped: numberAttr(tag, 'skipped'),
  };
}

/**
 * 在临时副本上真实执行 pytest。
 *
 * 只复制 `workspace/code`，因此 `__pycache__`/`.pytest_cache` 不会写回参考目录；
 * 关键字模块位于 `workspace/keywords`（`pytest.ini` 的 `pythonpath = . ..`
 * 需要它），所以一并复制到临时根的相邻位置。
 */
export function executePytest(
  runDir: string,
  pythonPath: string,
  errors: string[],
): ExecutionReport {
  const command: string[] = [];
  const base = mkdtempSync(join(tmpdir(), 'atd-golden-'));
  try {
    const temp = join(base, 'code');
    cpSync(join(runDir, 'workspace', 'code'), temp, { recursive: true });
    const keywords = join(runDir, 'workspace', 'keywords');
    if (existsSync(keywords)) {
      cpSync(keywords, join(base, 'keywords'), { recursive: true });
    }

    const junitPath = join(temp, 'junit.xml');
    const args = ['-m', 'pytest', temp, '-q', `--junitxml=${junitPath}`];
    command.push(pythonPath, ...args);
    const result = spawnSync(pythonPath, args, { cwd: temp, encoding: 'utf8' });
    const exitCode = typeof result.status === 'number' ? result.status : null;
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();

    if (result.error !== undefined) {
      errors.push(`pytest_execution_error: ${result.error.message}`);
    } else if (exitCode !== 0) {
      errors.push(`pytest_exit_code: ${String(exitCode)}`);
    }

    let summary: PytestSummary | null = null;
    if (isFile(junitPath)) {
      try {
        summary = summaryFromJunit(readFileSync(junitPath, 'utf8'));
      } catch {
        summary = null;
      }
    }

    return {
      python: pythonPath,
      command,
      exit_code: exitCode,
      summary,
      output: output.length > 4000 ? output.slice(-4000) : output,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(`pytest_execution_error: ${message}`);
    return {
      python: pythonPath,
      command,
      exit_code: null,
      summary: null,
      output: message,
    };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}
