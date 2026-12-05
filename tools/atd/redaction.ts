/** 对不可信文档中的 secrets 和 PII 做确定性脱敏。 */
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

import { isDict, pyRepr, ValueError } from './common.js';

export type RedactionPattern = [name: string, pattern: RegExp, replacement: string];

export interface RedactionFinding {
  pattern: string;
  count: number;
}

export const SECRET_PATTERNS: RedactionPattern[] = [
  [
    'private_key',
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED:private_key]',
  ],
  [
    'aws_access_key',
    /\bAKIA[0-9A-Z]{16}\b/g,
    '[REDACTED:aws_access_key]',
  ],
  [
    'github_token',
    /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
    '[REDACTED:github_token]',
  ],
  [
    'slack_token',
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    '[REDACTED:slack_token]',
  ],
  [
    'jwt',
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    '[REDACTED:jwt]',
  ],
  [
    'bearer_token',
    /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
    'Bearer [REDACTED:token]',
  ],
  [
    'credential_assignment',
    /^(\s*(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|token)\s*[:=]\s*)\S+.*$/gim,
    '$1[REDACTED:credential]',
  ],
];

export const PII_PATTERNS: RedactionPattern[] = [
  [
    'email',
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    '[REDACTED:email]',
  ],
  [
    'cn_mobile',
    /(?<!\d)1[3-9]\d{9}(?!\d)/g,
    '[REDACTED:phone]',
  ],
  [
    'cn_id_card',
    /(?<!\d)\d{17}[\dXx](?!\d)/g,
    '[REDACTED:id_number]',
  ],
];

export const MODES = ['none', 'secrets', 'pii', 'all'];
export const CUSTOM_PATTERNS_ENV = 'ATD_REDACTION_PATTERNS';

/** 从 YAML/JSON 加载自定义脱敏模式。 */
export function loadPatterns(path: string): RedactionPattern[] {
  let data: unknown;
  try {
    data = parseYaml(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new ValueError(`脱敏模式文件无效 ${path}：${String(error)}`);
  }
  const items = isDict(data) ? data['patterns'] : data;
  if (!Array.isArray(items)) {
    throw new ValueError(`脱敏模式文件无效 ${path}：应为 patterns 列表`);
  }

  const patterns: RedactionPattern[] = [];
  items.forEach((item, index) => {
    if (!isDict(item)) {
      throw new ValueError(`${path}：pattern[${index}] 不是对象`);
    }
    const name = item['name'];
    const pattern = item['pattern'];
    if (!name || !pattern) {
      throw new ValueError(`${path}：pattern[${index}] 需要 name 和 pattern`);
    }
    let flags = 'g';
    const rawFlags = item['flags'] ?? [];
    let flagList: unknown[] = [];
    if (Array.isArray(rawFlags)) flagList = rawFlags;
    else if (typeof rawFlags === 'string') flagList = [...rawFlags];
    for (const flag of flagList) {
      const normalized = String(flag).toUpperCase();
      if (normalized === 'IGNORECASE') flags += 'i';
      else if (normalized === 'MULTILINE') flags += 'm';
      else if (normalized === 'DOTALL') flags += 's';
      else {
        throw new ValueError(
          `${path}：pattern[${index}] 使用了未知 flag ${pyRepr(flag)}`,
        );
      }
    }
    let compiled: RegExp;
    try {
      compiled = new RegExp(String(pattern), flags);
    } catch (error) {
      throw new ValueError(
        `${path}：模式 ${pyRepr(String(name))} 无效：${String(error)}`,
      );
    }
    const replacement = String(item['replacement'] ?? `[REDACTED:${String(name)}]`);
    patterns.push([String(name), compiled, replacement]);
  });
  return patterns;
}

export function patternsFromEnv(): RedactionPattern[] {
  const configured = (process.env[CUSTOM_PATTERNS_ENV] ?? '').trim();
  return configured ? loadPatterns(configured) : [];
}

function patternsFor(mode: string): RedactionPattern[] {
  if (mode === 'none') return [];
  if (mode === 'secrets') return SECRET_PATTERNS;
  if (mode === 'pii') return PII_PATTERNS;
  if (mode === 'all') return [...SECRET_PATTERNS, ...PII_PATTERNS];
  throw new ValueError(`未知的脱敏模式：${pyRepr(mode)}`);
}

/** 返回脱敏后的文本和确定性的发现计数。 */
export function redactText(
  text: string,
  mode = 'secrets',
  extraPatterns?: RedactionPattern[] | null,
): [string, RedactionFinding[]] {
  const findings: Record<string, number> = {};
  let redacted = text;
  for (const [name, pattern, replacement] of [
    ...patternsFor(mode),
    ...(extraPatterns ?? []),
  ]) {
    const matches = redacted.match(pattern);
    const count = matches ? matches.length : 0;
    if (count > 0) {
      redacted = redacted.replace(pattern, replacement);
      findings[name] = (findings[name] ?? 0) + count;
    }
  }
  const result = Object.keys(findings)
    .sort()
    .map((name) => ({ pattern: name, count: findings[name] }));
  return [redacted, result];
}
