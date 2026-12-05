import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { CommitSummary } from './types.js';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 5_000;
const GIT_MAX_BUFFER = 2 * 1024 * 1024;

export interface GitProductState {
  available: boolean;
  branch: string | null;
  error: string | null;
}

export interface GitChanges {
  available: boolean;
  paths: string[];
  error: string | null;
}

interface GitResult {
  ok: boolean;
  stdout: string;
  error: string | null;
}

async function runGit(
  productRoot: string,
  args: string[],
): Promise<GitResult> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', productRoot, ...args],
      { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER },
    );
    return { ok: true, stdout, error: null };
  } catch (error) {
    const failure = error as { stderr?: string; message?: string };
    return {
      ok: false,
      stdout: '',
      error: (failure.stderr || failure.message || 'git failed').trim(),
    };
  }
}

function uniquePaths(paths: string[]): string[] {
  return [...new Set(paths.filter((path) => path !== ''))];
}

export async function gitBranch(
  productRoot: string,
): Promise<GitProductState> {
  const result = await runGit(productRoot, [
    'rev-parse',
    '--abbrev-ref',
    'HEAD',
  ]);
  if (!result.ok) {
    return { available: false, branch: null, error: result.error };
  }
  const branch = result.stdout.trim();
  return { available: true, branch: branch === '' ? null : branch, error: null };
}

function within(path: string, prefixes: string[]): boolean {
  if (prefixes.length === 0) {
    return true;
  }
  return prefixes.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

export async function gitChangedFiles(
  productRoot: string,
  paths: string[],
): Promise<GitChanges> {
  const prefixes = uniquePaths(paths);
  const args = ['status', '--porcelain=v1', '-z', '--untracked-files=all'];
  if (prefixes.length > 0) {
    args.push('--', ...prefixes);
  }
  const result = await runGit(productRoot, args);
  if (!result.ok) {
    return { available: false, paths: [], error: result.error };
  }
  const tokens = result.stdout.split('\0');
  const changed: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const entry = tokens[index];
    if (entry === '' || entry.length < 4) {
      continue;
    }
    const status = entry.slice(0, 2);
    const path = entry.slice(3);
    if (status.includes('R') || status.includes('C')) {
      // -z rename/copy entries carry the original path as the next token.
      index += 1;
    }
    if (within(path, prefixes)) {
      changed.push(path);
    }
  }
  return { available: true, paths: [...new Set(changed)].sort(), error: null };
}

function logArgs(paths: string[], limit: number): string[] {
  const args = [
    'log',
    '-n',
    String(limit),
    '--format=%H%x1f%h%x1f%cI%x1f%s',
  ];
  const prefixes = uniquePaths(paths);
  if (prefixes.length > 0) {
    args.push('--', ...prefixes);
  }
  return args;
}

function parseCommit(line: string): CommitSummary {
  const [sha = '', shortSha = '', at = '', ...subjectParts] =
    line.split('\x1f');
  return {
    sha,
    shortSha,
    at,
    subject: subjectParts.join('\x1f'),
  };
}

export async function gitLastCommit(
  productRoot: string,
  paths: string[],
): Promise<CommitSummary | null> {
  const result = await runGit(productRoot, logArgs(paths, 1));
  if (!result.ok) {
    return null;
  }
  const line = result.stdout
    .split('\n')
    .map((value) => value.trim())
    .find((value) => value !== '');
  return line === undefined ? null : parseCommit(line);
}

export async function gitLog(
  productRoot: string,
  paths: string[],
  limit = 20,
): Promise<CommitSummary[]> {
  const result = await runGit(productRoot, logArgs(paths, limit));
  if (!result.ok) {
    return [];
  }
  return result.stdout
    .split('\n')
    .map((value) => value.trim())
    .filter((value) => value !== '')
    .map(parseCommit);
}
