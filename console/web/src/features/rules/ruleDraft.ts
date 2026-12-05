import type { RuleView } from '../../api/types';

export type RuleDraft = Record<string, unknown>;

const KEY_ORDER = [
  'id',
  'name',
  'scope',
  'type',
  'priority',
  'category',
  'enabled',
  'version',
  'condition',
  'instruction',
  'validation',
  'overrides',
  'terms',
  'artifact_types',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

export function draftFromRule(rule?: RuleView): RuleDraft {
  if (!rule) {
    return {
      id: '',
      name: '',
      scope: 'user',
      type: 'default',
      priority: 50,
      category: '',
      enabled: true,
      version: '1',
      condition: [],
      instruction: [],
      validation: [],
    };
  }

  const draft: RuleDraft = { ...(rule as unknown as RuleDraft) };
  delete draft.file;
  delete draft.source;
  delete draft.editable;
  if ('artifactTypes' in draft) {
    if (!('artifact_types' in draft)) {
      draft.artifact_types = draft.artifactTypes;
    }
    delete draft.artifactTypes;
  }
  draft.condition = normalizeList(draft.condition);
  draft.instruction = normalizeList(draft.instruction);
  draft.validation = normalizeList(draft.validation);
  return draft;
}

function formatKey(key: string): string {
  if (/^[A-Za-z0-9_一-鿿][A-Za-z0-9_\-一-鿿]*$/.test(key)) {
    return key;
  }
  return JSON.stringify(key);
}

function formatString(value: string): string {
  if (value === '' || value !== value.trim()) {
    return JSON.stringify(value);
  }
  if (/^(true|false|null|~|yes|no|on|off)$/i.test(value)) {
    return JSON.stringify(value);
  }
  if (/^-?\d+(\.\d+)?$/.test(value)) {
    return JSON.stringify(value);
  }
  if (!/^[A-Za-z0-9_一-鿿][A-Za-z0-9_\-. /#一-鿿]*$/.test(value)) {
    return JSON.stringify(value);
  }
  if (value.includes(': ') || value.includes(' #')) {
    return JSON.stringify(value);
  }
  return value;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'string') {
    return formatString(value);
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'null';
  }
  if (typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

export function draftToYaml(draft: RuleDraft): string {
  const known = KEY_ORDER.filter((key) => key in draft);
  const extra = Object.keys(draft).filter((key) => !KEY_ORDER.includes(key));
  const lines = [...known, ...extra].map(
    (key) => `${formatKey(key)}: ${formatValue(draft[key])}`,
  );
  return `${lines.join('\n')}\n`;
}

interface YamlLine {
  indent: number;
  content: string;
}

function toLines(text: string): YamlLine[] {
  const lines: YamlLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.replace(/\s+$/, '');
    const content = trimmed.trim();
    if (!content || content.startsWith('#')) {
      continue;
    }
    const indentMatch = trimmed.match(/^ */);
    const indent = indentMatch ? indentMatch[0].length : 0;
    lines.push({ indent, content: trimmed.slice(indent) });
  }
  return lines;
}

function isSequence(content: string): boolean {
  return content === '-' || content.startsWith('- ');
}

function splitKey(content: string): { key: string; rest: string | null } | null {
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    if (char === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (char === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (char === ':' && !inSingle && !inDouble) {
      const next = content[index + 1];
      if (next === undefined || /\s/.test(next)) {
        return {
          key: content.slice(0, index).trim(),
          rest: next === undefined ? null : content.slice(index + 1).trim(),
        };
      }
    }
  }
  return null;
}

function parseKey(raw: string): string {
  const key = raw.trim();
  if (key.startsWith('"')) {
    return String(JSON.parse(key));
  }
  if (key.startsWith("'") && key.endsWith("'")) {
    return key.slice(1, -1).replace(/''/g, "'");
  }
  return key;
}

function stripComment(raw: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (char === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (char === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (
      char === '#' &&
      !inSingle &&
      !inDouble &&
      (index === 0 || /\s/.test(raw[index - 1]))
    ) {
      return raw.slice(0, index).trimEnd();
    }
  }
  return raw;
}

function parseScalar(raw: string): unknown {
  const value = stripComment(raw.trim());
  if (!value || value === '~' || value === 'null') {
    return null;
  }
  if (/^true$/i.test(value)) {
    return true;
  }
  if (/^false$/i.test(value)) {
    return false;
  }
  if (/^-?\d+$/.test(value)) {
    return Number(value);
  }
  if (/^-?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) {
    return Number(value);
  }
  if (value.startsWith('[') || value.startsWith('{') || value.startsWith('"')) {
    return JSON.parse(value);
  }
  if (value.startsWith("'")) {
    const end = value.lastIndexOf("'");
    if (end <= 0) {
      throw new Error('单引号字符串缺少结束引号');
    }
    return value.slice(1, end).replace(/''/g, "'");
  }
  return value;
}

function parseMapping(
  lines: YamlLine[],
  start: number,
  indent: number,
): { value: RuleDraft; next: number } {
  const result: RuleDraft = {};
  let index = start;

  while (index < lines.length && lines[index].indent === indent) {
    if (isSequence(lines[index].content)) {
      throw new Error(`第 ${index + 1} 行不是映射项`);
    }
    const split = splitKey(lines[index].content);
    if (!split || !split.key) {
      throw new Error(`第 ${index + 1} 行不是有效的映射项`);
    }
    const key = parseKey(split.key);
    if (split.rest) {
      result[key] = parseScalar(split.rest);
      index += 1;
    } else if (index + 1 < lines.length && lines[index + 1].indent > indent) {
      const child = parseBlock(lines, index + 1);
      result[key] = child.value;
      index = child.next;
    } else {
      result[key] = null;
      index += 1;
    }
  }

  if (index < lines.length && lines[index].indent > indent) {
    throw new Error(`第 ${index + 1} 行缩进不正确`);
  }
  return { value: result, next: index };
}

function parseSequence(
  lines: YamlLine[],
  start: number,
  indent: number,
): { value: unknown[]; next: number } {
  const result: unknown[] = [];
  let index = start;

  while (
    index < lines.length &&
    lines[index].indent === indent &&
    isSequence(lines[index].content)
  ) {
    const rest = lines[index].content.replace(/^-\s?/, '');
    if (!rest) {
      if (index + 1 < lines.length && lines[index + 1].indent > indent) {
        const child = parseBlock(lines, index + 1);
        result.push(child.value);
        index = child.next;
      } else {
        result.push(null);
        index += 1;
      }
      continue;
    }

    const split = splitKey(rest);
    if (!split) {
      result.push(parseScalar(rest));
      index += 1;
      continue;
    }

    const item: RuleDraft = {};
    const key = parseKey(split.key);
    if (split.rest) {
      item[key] = parseScalar(split.rest);
      index += 1;
    } else if (
      index + 1 < lines.length &&
      lines[index + 1].indent > indent
    ) {
      const child = parseBlock(lines, index + 1);
      item[key] = child.value;
      index = child.next;
    } else {
      item[key] = null;
      index += 1;
    }

    if (index < lines.length && lines[index].indent > indent) {
      const child = parseMapping(lines, index, lines[index].indent);
      Object.assign(item, child.value);
      index = child.next;
    }
    result.push(item);
  }

  return { value: result, next: index };
}

function parseBlock(
  lines: YamlLine[],
  start: number,
): { value: unknown; next: number } {
  const indent = lines[start].indent;
  if (isSequence(lines[start].content)) {
    return parseSequence(lines, start, indent);
  }
  const parsed = parseMapping(lines, start, indent);
  return { value: parsed.value, next: parsed.next };
}

export function yamlToDraft(text: string): RuleDraft {
  const trimmed = text.trim();
  if (!trimmed) {
    return {};
  }
  if (trimmed.startsWith('{')) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isRecord(parsed)) {
      throw new Error('YAML 根节点必须是映射');
    }
    return parsed;
  }

  const lines = toLines(text);
  if (lines.length === 0) {
    return {};
  }
  const parsed = parseBlock(lines, 0);
  if (parsed.next < lines.length) {
    throw new Error(`第 ${parsed.next + 1} 行无法解析`);
  }
  if (!isRecord(parsed.value)) {
    throw new Error('YAML 根节点必须是映射');
  }
  return parsed.value;
}
