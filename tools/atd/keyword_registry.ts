/** 关键字骨架生成与静态校验，闭合 `keyword-ir` 的实现状态环。
 *
 * 本模块是确定性工具：只读取 `keyword-ir`、写 Python 骨架、做词法校验并
 * 回写状态/哈希，不执行 Python。默认只做结构校验；传入 `withExecution`
 * 时再读取最新执行报告，引用用例全部通过且非 flaky 才把 `implemented`
 * 提升为 `verified`。
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { toAutomationSlug } from './automation_plan.js';
import {
  ValueError,
  loadJson,
  sha256File,
  sha256Text,
  writeJsonAtomic,
  writeTextAtomic,
} from './common.js';
import { isWithin } from './security.js';

export interface ScaffoldKeywordOptions {
  runDir: string;
  keywordId: string;
  /** 默认：<runDir>/workspace。关键字路径是项目相对路径。 */
  keywordsRoot?: string;
  /** 是否写文件；默认 true。false 时只计算、不落盘。 */
  apply?: boolean;
}

export interface ScaffoldKeywordResult {
  keywordPath: string;
  keywordIrPath: string;
  entry: Record<string, unknown>;
}

export interface VerifyKeywordOptions {
  runDir: string;
  /** 只校验这个关键字；省略时校验全部条目。 */
  keywordId?: string;
  keywordsRoot?: string;
  apply?: boolean;
  /** 默认 false：只做结构校验；true 时用执行报告决定是否提升为 verified。 */
  withExecution?: boolean;
}

export interface KeywordVerification {
  keyword_id: string;
  path: string;
  status: 'implemented' | 'failed' | 'missing' | 'verified';
  errors: string[];
  /** 仅 withExecution 时出现：本条是否被提升为 verified。 */
  promoted_to_verified?: boolean;
  /** 仅 withExecution 时出现：`<run_id>/<case_id>` 形式通过证据。 */
  execution_evidence?: string[];
}

export interface VerifyKeywordResult {
  keywordIrPath: string;
  results: KeywordVerification[];
}

type Dict = Record<string, unknown>;

const KEYWORD_IR_RELATIVE = join('artifacts', 'keyword-ir.json');
const EXECUTION_REPORT_RELATIVE = join('artifacts', 'execution-report-ir.json');
const FLAKE_REPORT_RELATIVE = join('artifacts', 'flake-report-ir.json');

function asDict(value: unknown): Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Dict)
    : {};
}

function str(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return String(value);
}

function loadKeywordIr(runDir: string): { path: string; ir: Dict } {
  const path = join(runDir, KEYWORD_IR_RELATIVE);
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new ValueError(`缺少 keyword-ir：${path}`);
  }
  const ir = loadJson(path);
  if (!Array.isArray(ir['keywords'])) {
    throw new ValueError(`keyword-ir 缺少 keywords 数组：${path}`);
  }
  return { path, ir };
}

function keywordEntries(ir: Dict): Dict[] {
  const list = ir['keywords'];
  if (!Array.isArray(list)) return [];
  return list.filter(
    (item): item is Dict =>
      typeof item === 'object' && item !== null && !Array.isArray(item),
  );
}

function findEntry(ir: Dict, keywordId: string): Dict {
  const entry = keywordEntries(ir).find(
    (item) => str(item['keyword_id']) === keywordId,
  );
  if (entry === undefined) {
    throw new ValueError(`keyword-ir 中不存在关键字：${keywordId}`);
  }
  return entry;
}

/** 项目相对 POSIX 路径解析；绝对路径、反斜杠与越界都在写入前拒绝。 */
function resolveKeywordPath(keywordsRoot: string, rawPath: unknown): string {
  const relativePath = str(rawPath);
  if (
    !relativePath ||
    relativePath.startsWith('/') ||
    relativePath.includes('\\') ||
    /^[A-Za-z]:/.test(relativePath)
  ) {
    throw new ValueError(`无效的关键字路径：${relativePath}`);
  }
  const target = resolve(keywordsRoot, ...relativePath.split('/'));
  if (!isWithin(keywordsRoot, target)) {
    throw new ValueError(`关键字路径必须位于 keywordsRoot 内：${relativePath}`);
  }
  return target;
}

function functionNameFromSignature(signature: unknown): string | undefined {
  if (typeof signature !== 'string') return undefined;
  const defMatch = /\b(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(signature);
  if (defMatch) return defMatch[1];
  // 设计文档里也允许裸签名：create_order(sku, quantity)
  const bareMatch = /^\s*(?:async\s+)?(?:def\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(signature);
  return bareMatch ? bareMatch[1] : undefined;
}

/** 没有签名时从 keyword_id 推导合法的 snake_case 函数名。 */
function derivedFunctionName(keywordId: string): string {
  const slug = toAutomationSlug(keywordId);
  if (!slug) return 'keyword';
  return /^[0-9]/.test(slug) ? `kw_${slug}` : slug;
}

function functionNameFor(entry: Dict): string {
  return (
    functionNameFromSignature(entry['signature']) ??
    derivedFunctionName(str(entry['keyword_id']))
  );
}

/** 生成确定性的 Python 骨架内容。签名自带冒号时不重复追加。 */
function renderSkeleton(
  signature: string | undefined,
  name: string,
  keywordId: string,
): string {
  let header: string;
  const trimmed = (signature ?? '').trim();
  if (trimmed) {
    header = trimmed.endsWith(':') ? trimmed : `${trimmed}:`;
  } else {
    header = `def ${name}():`;
  }
  const message = JSON.stringify(`待实现：${keywordId}`);
  return (
    'from __future__ import annotations\n' +
    '\n' +
    '\n' +
    `${header}\n` +
    `    raise NotImplementedError(${message})\n`
  );
}

/** 判断现有文件是否已是本工具会写出的骨架（函数定义 + NotImplementedError）。 */
function containsExpectedSkeleton(text: string, name: string): boolean {
  return text.includes(`def ${name}(`) && text.includes('NotImplementedError');
}

/** 把字符串与注释内容清空（换行保留），供括号扫描使用。 */
function maskPythonStringsAndComments(source: string): string {
  const chars = source.split('');
  let i = 0;
  while (i < source.length) {
    const ch = source[i];

    if (ch === '#') {
      while (i < source.length && source[i] !== '\n') {
        chars[i] = ' ';
        i += 1;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      const triple = source.startsWith(ch.repeat(3), i);
      const quote = triple ? ch.repeat(3) : ch;
      for (let k = 0; k < quote.length; k += 1) chars[i + k] = ' ';
      i += quote.length;

      while (i < source.length) {
        if (source[i] === '\\') {
          chars[i] = ' ';
          i += 1;
          if (i < source.length) {
            if (source[i] !== '\n') chars[i] = ' ';
            i += 1;
          }
          continue;
        }
        if (triple) {
          if (source.startsWith(quote, i)) {
            for (let k = 0; k < 3; k += 1) chars[i + k] = ' ';
            i += 3;
            break;
          }
          if (source[i] !== '\n') chars[i] = ' ';
          i += 1;
          continue;
        }
        if (source[i] === '\n') break;
        if (source[i] === ch) {
          chars[i] = ' ';
          i += 1;
          break;
        }
        chars[i] = ' ';
        i += 1;
      }
      continue;
    }

    i += 1;
  }

  return chars.join('');
}

function bracketErrors(source: string, displayPath: string): string[] {
  const masked = maskPythonStringsAndComments(source);
  const stack: Array<{ ch: string; line: number }> = [];
  const closers: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const errors: string[] = [];
  let line = 1;

  for (let i = 0; i < masked.length; i += 1) {
    const ch = masked[i];
    if (ch === '\n') {
      line += 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push({ ch, line });
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      const top = stack.pop();
      if (top === undefined || top.ch !== closers[ch]) {
        errors.push(`unbalanced_brackets: ${displayPath}:${line} 意外的 ${ch}`);
      }
    }
  }

  for (const open of stack) {
    errors.push(
      `unbalanced_brackets: ${displayPath}:${open.line} 未闭合的 ${open.ch}`,
    );
  }
  return errors;
}

function verifyFile(
  absolutePath: string,
  displayPath: string,
  name: string,
): { status: 'implemented' | 'failed'; errors: string[] } {
  const text = readFileSync(absolutePath, 'utf8');
  const errors: string[] = [];

  if (!text.includes(`def ${name}(`)) {
    errors.push(`missing_function: ${displayPath} 缺少 def ${name}(`);
  }
  if (text.includes('NotImplementedError')) {
    errors.push(`not_implemented: ${displayPath} 仍包含 NotImplementedError`);
  }
  if (/raise\s+NotImplementedError/.test(text)) {
    errors.push(`not_implemented_raise: ${displayPath} 仍抛出 NotImplementedError`);
  }
  errors.push(...bracketErrors(text, displayPath));

  return { status: errors.length === 0 ? 'implemented' : 'failed', errors };
}

interface ExecutionEvidence {
  runId: string;
  statusByCase: Map<string, string>;
  flakyCases: Set<string>;
}

function readOptionalJson(path: string): Dict | undefined {
  if (!existsSync(path) || !statSync(path).isFile()) return undefined;
  return loadJson(path);
}

/** 取最新一次运行：finished_at 最大者，时间相同取 runs[] 中靠后的。 */
function selectLatestRun(runs: Dict[]): Dict | undefined {
  if (runs.length === 0) return undefined;
  let bestIndex = 0;
  let bestTime = str(runs[0]['finished_at']);
  for (let i = 1; i < runs.length; i += 1) {
    const time = str(runs[i]['finished_at']);
    if (time >= bestTime) {
      bestIndex = i;
      bestTime = time;
    }
  }
  return runs[bestIndex];
}

function flakyCaseIds(runDir: string): Set<string> {
  const flaky = new Set<string>();
  const report = readOptionalJson(join(runDir, FLAKE_REPORT_RELATIVE));
  if (report === undefined) return flaky;
  const rawCases = report['cases'];
  if (!Array.isArray(rawCases)) return flaky;
  for (const item of rawCases) {
    const entry = asDict(item);
    if (entry['flaky'] !== true) continue;
    const caseId = str(entry['case_id']);
    if (caseId) flaky.add(caseId);
  }
  return flaky;
}

function loadExecutionEvidence(runDir: string): ExecutionEvidence | undefined {
  const report = readOptionalJson(join(runDir, EXECUTION_REPORT_RELATIVE));
  if (report === undefined) return undefined;

  const rawRuns = report['runs'];
  const runs = Array.isArray(rawRuns)
    ? rawRuns.filter(
        (item): item is Dict =>
          typeof item === 'object' && item !== null && !Array.isArray(item),
      )
    : [];
  const latest = selectLatestRun(runs);
  const statusByCase = new Map<string, string>();
  if (latest !== undefined) {
    const rawResults = latest['results'];
    if (Array.isArray(rawResults)) {
      for (const item of rawResults) {
        const result = asDict(item);
        const caseId = str(result['case_id']);
        if (caseId) statusByCase.set(caseId, str(result['status']));
      }
    }
  }
  return {
    runId: latest === undefined ? '' : str(latest['run_id']),
    statusByCase,
    flakyCases: flakyCaseIds(runDir),
  };
}

/** 按引用用例的最新执行结果决定是否可提升为 verified。 */
function evaluateExecution(
  entry: Dict,
  evidence: ExecutionEvidence,
): {
  promotedToVerified: boolean;
  errors: string[];
  executionEvidence: string[];
} {
  const rawCaseIds = entry['case_ids'];
  const caseIds = Array.isArray(rawCaseIds)
    ? rawCaseIds.map((value) => str(value)).filter((value) => value !== '')
    : [];
  if (caseIds.length === 0) {
    return {
      promotedToVerified: false,
      errors: ['no_case_evidence'],
      executionEvidence: [],
    };
  }

  const executionEvidence: string[] = [];
  const flaky: string[] = [];
  const notPassed: string[] = [];
  const missing: string[] = [];

  for (const caseId of caseIds) {
    if (evidence.flakyCases.has(caseId)) flaky.push(caseId);
    const status = evidence.statusByCase.get(caseId);
    if (status === undefined) {
      missing.push(caseId);
      continue;
    }
    if (status === 'passed') {
      executionEvidence.push(`${evidence.runId}/${caseId}`);
    } else {
      notPassed.push(`${caseId}=${status}`);
    }
  }

  const errors: string[] = [];
  if (flaky.length > 0) errors.push(`execution_flaky: ${flaky.join(', ')}`);
  if (notPassed.length > 0) {
    errors.push(`execution_not_passed: ${notPassed.join(', ')}`);
  }
  if (missing.length > 0) {
    errors.push(`execution_result_missing: ${missing.join(', ')}`);
  }

  return {
    promotedToVerified:
      errors.length === 0 && executionEvidence.length === caseIds.length,
    errors,
    executionEvidence,
  };
}

export function scaffoldKeyword(
  options: ScaffoldKeywordOptions,
): ScaffoldKeywordResult {
  const runDir = resolve(options.runDir);
  const keywordsRoot = resolve(
    options.keywordsRoot ?? join(runDir, 'workspace'),
  );
  const apply = options.apply !== false;
  const { path: keywordIrPath, ir } = loadKeywordIr(runDir);
  const entry = findEntry(ir, options.keywordId);

  const keywordPath = resolveKeywordPath(keywordsRoot, entry['path']);
  const name = functionNameFor(entry);
  const signature =
    typeof entry['signature'] === 'string' ? entry['signature'] : undefined;

  if (existsSync(keywordPath) && statSync(keywordPath).isFile()) {
    // 已存在实现：永不覆盖；只有确认是骨架时才把 missing 提升为 scaffolded。
    if (str(entry['status']) === 'missing') {
      const text = readFileSync(keywordPath, 'utf8');
      if (containsExpectedSkeleton(text, name)) {
        entry['status'] = 'scaffolded';
      }
    }
  } else {
    const content = renderSkeleton(signature, name, options.keywordId);
    if (apply) {
      writeTextAtomic(keywordPath, content);
      entry['status'] = 'scaffolded';
      entry['implementation_hash'] = sha256File(keywordPath);
    } else {
      // 干跑：用将写入内容的哈希，保证 apply 后结果一致。
      entry['status'] = 'scaffolded';
      entry['implementation_hash'] = sha256Text(content);
    }
  }

  if (apply) {
    writeJsonAtomic(keywordIrPath, ir);
  }

  return { keywordPath, keywordIrPath, entry };
}

export function verifyKeyword(
  options: VerifyKeywordOptions,
): VerifyKeywordResult {
  const runDir = resolve(options.runDir);
  const keywordsRoot = resolve(
    options.keywordsRoot ?? join(runDir, 'workspace'),
  );
  const apply = options.apply !== false;
  const { path: keywordIrPath, ir } = loadKeywordIr(runDir);

  const selected =
    options.keywordId === undefined
      ? keywordEntries(ir)
      : [findEntry(ir, options.keywordId)];

  const withExecution = options.withExecution === true;
  const executionEvidence = withExecution
    ? loadExecutionEvidence(runDir)
    : undefined;

  const results: KeywordVerification[] = [];
  for (const entry of selected) {
    const keywordId = str(entry['keyword_id']);
    const displayPath = str(entry['path']);
    const absolutePath = resolveKeywordPath(keywordsRoot, displayPath);
    const name = functionNameFor(entry);

    if (!existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
      entry['status'] = 'missing';
      delete entry['implementation_hash'];
      const missingResult: KeywordVerification = {
        keyword_id: keywordId,
        path: displayPath,
        status: 'missing',
        errors: [`missing_file: ${displayPath}`],
      };
      if (withExecution) {
        missingResult.promoted_to_verified = false;
        missingResult.execution_evidence = [];
      }
      results.push(missingResult);
      continue;
    }

    const verified = verifyFile(absolutePath, displayPath, name);
    entry['status'] = verified.status;
    entry['implementation_hash'] = sha256File(absolutePath);
    const result: KeywordVerification = {
      keyword_id: keywordId,
      path: displayPath,
      status: verified.status,
      errors: verified.errors,
    };

    if (withExecution) {
      result.promoted_to_verified = false;
      result.execution_evidence = [];
      if (verified.status === 'implemented') {
        if (executionEvidence === undefined) {
          result.errors = [...result.errors, 'execution_evidence_missing'];
        } else {
          const evaluated = evaluateExecution(entry, executionEvidence);
          result.errors = [...result.errors, ...evaluated.errors];
          result.execution_evidence = evaluated.executionEvidence;
          result.promoted_to_verified = evaluated.promotedToVerified;
          if (evaluated.promotedToVerified) {
            result.status = 'verified';
            entry['status'] = 'verified';
          }
        }
      }
    }

    results.push(result);
  }

  if (apply) {
    writeJsonAtomic(keywordIrPath, ir);
  }

  return { keywordIrPath, results };
}

/* 与 Python 模块同名的 snake_case 别名，供 CLI/宿主接线使用。 */
export const scaffold_keyword = scaffoldKeyword;
export const verify_keyword = verifyKeyword;
