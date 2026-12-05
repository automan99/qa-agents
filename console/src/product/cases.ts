import { readFile } from 'node:fs/promises';
import { parseAllDocuments } from 'yaml';
import type { ConsoleConfig } from '../config.js';
import { HttpError } from '../errors.js';
import { assertRegularFile } from './files.js';
import { resolveProductFile } from './paths.js';
import type {
  ParsedCaseFile,
  ProductCaseDetail,
  ProductCaseStep,
  ProductCaseSummary,
} from './types.js';
import { walkFiles } from './walk.js';

function isDict(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function normalizeCaseKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function toStep(value: unknown): ProductCaseStep {
  if (!isDict(value)) {
    return { action: value === undefined || value === null ? '' : String(value), expected: '' };
  }
  return {
    action: String(value.step ?? value.action ?? ''),
    expected: String(value.expected ?? ''),
  };
}

function fallbackSteps(item: Record<string, unknown>): ProductCaseStep[] {
  const steps = stringArray(item.steps);
  const expected = stringArray(item.expected_results);
  const length = Math.max(steps.length, expected.length);
  return Array.from({ length }, (_, index) => ({
    action: steps[index] ?? '',
    expected: expected[index] ?? '',
  }));
}

function legacyCase(
  requirement: string,
  file: string,
  raw: string,
): ProductCaseDetail {
  return {
    id: file,
    caseCode: null,
    title: file,
    modulePath: '未分类',
    caseType: '未知',
    priority: '—',
    testMethod: '—',
    status: null,
    tags: [],
    file,
    legacy: true,
    requirement,
    preconditions: [],
    steps: [],
    postconditions: [],
    testData: [],
    requirementIds: [],
    testPointIds: [],
    designMethod: null,
    demandId: null,
    extensionFields: {},
    raw,
    script: null,
  };
}

function toCaseDetail(
  requirement: string,
  file: string,
  item: Record<string, unknown>,
  index: number,
  raw: string,
): ProductCaseDetail {
  const caseCode =
    typeof item.case_code === 'string' && item.case_code.trim() !== ''
      ? item.case_code.trim()
      : null;
  const content = isDict(item.content) ? item.content : null;
  const steps =
    content && Array.isArray(content.steps)
      ? content.steps.map(toStep)
      : fallbackSteps(item);
  return {
    id: caseCode ?? `${file}#${index}`,
    caseCode,
    title: stringOr(item.name, caseCode ?? '未命名用例'),
    modulePath: stringOr(item.path, '未分类'),
    caseType: stringOr(item.case_type, '未知'),
    priority: stringOr(item.priority, '—'),
    testMethod: stringOr(item.test_method, '—'),
    status: typeof item.status === 'string' ? item.status : null,
    tags: stringArray(item.tags),
    file,
    legacy: caseCode === null || content === null,
    requirement,
    preconditions: content
      ? stringArray(content.preconditions)
      : stringArray(item.preconditions),
    steps,
    postconditions: content
      ? stringArray(content.postconditions)
      : stringArray(item.postconditions),
    testData: Array.isArray(item.test_data) ? item.test_data : [],
    requirementIds: stringArray(item.requirement_ids),
    testPointIds: stringArray(item.test_point_ids),
    designMethod:
      typeof item.design_method === 'string' ? item.design_method : null,
    demandId: typeof item.demand_id === 'string' ? item.demand_id : null,
    extensionFields: isDict(item.extension_fields) ? item.extension_fields : {},
    raw,
    script: null,
  };
}

function caseItems(value: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(value)) {
    return value.map((item) => (isDict(item) ? item : {}));
  }
  if (isDict(value)) {
    if (Array.isArray(value.cases)) {
      return value.cases.map((item) => (isDict(item) ? item : {}));
    }
    return [value];
  }
  return null;
}

export function parseCaseFile(
  requirement: string,
  file: string,
  raw: string,
): ParsedCaseFile {
  const errors: string[] = [];
  let documents;
  try {
    documents = parseAllDocuments(raw);
  } catch (error) {
    errors.push(`${file}: ${errorMessage(error)}`);
    return { cases: [legacyCase(requirement, file, raw)], errors };
  }

  const cases: ProductCaseDetail[] = [];
  for (const document of documents) {
    if (document.errors.length > 0) {
      errors.push(`${file}: ${errorMessage(document.errors[0])}`);
      cases.push(legacyCase(requirement, file, raw));
      continue;
    }
    let value: unknown;
    try {
      value = document.toJS();
    } catch (error) {
      errors.push(`${file}: ${errorMessage(error)}`);
      cases.push(legacyCase(requirement, file, raw));
      continue;
    }
    const items = caseItems(value);
    if (items === null) {
      errors.push(`${file}: unsupported Case YAML shape`);
      cases.push(legacyCase(requirement, file, raw));
      continue;
    }
    for (const [index, item] of items.entries()) {
      cases.push(toCaseDetail(requirement, file, item, index, raw));
    }
  }
  return { cases, errors };
}

function toSummary(item: ProductCaseDetail): ProductCaseSummary {
  return {
    id: item.id,
    caseCode: item.caseCode,
    title: item.title,
    modulePath: item.modulePath,
    caseType: item.caseType,
    priority: item.priority,
    testMethod: item.testMethod,
    status: item.status,
    tags: item.tags,
    file: item.file,
    legacy: item.legacy,
  };
}

export async function listCaseRequirementIds(
  config: ConsoleConfig,
): Promise<string[]> {
  const prefix = `${config.productDirs.cases}/`;
  const files = await walkFiles(config.productRoot, config.productDirs.cases, {
    extensions: ['.yaml', '.yml'],
  });
  const ids = new Set<string>();
  for (const file of files) {
    const withoutPrefix = file.path.startsWith(prefix)
      ? file.path.slice(prefix.length)
      : file.path;
    const directory = withoutPrefix.split('/').slice(0, -1).join('/');
    if (directory !== '') {
      ids.add(directory);
    }
  }
  return [...ids].sort((left, right) => left.localeCompare(right, 'zh-CN'));
}

export async function listCases(
  config: ConsoleConfig,
  requirement?: string,
): Promise<{ items: ProductCaseSummary[]; warnings: string[] }> {
  const ids =
    requirement !== undefined
      ? [requirement]
      : await listCaseRequirementIds(config);
  const items: ProductCaseSummary[] = [];
  const warnings: string[] = [];
  for (const id of ids) {
    const relativeDir = `${config.productDirs.cases}/${id}`;
    const files = await walkFiles(config.productRoot, relativeDir, {
      extensions: ['.yaml', '.yml'],
    });
    for (const file of files) {
      let raw: string;
      try {
        raw = await readFile(
          await resolveProductFile(config.productRoot, file.path),
          'utf8',
        );
      } catch (error) {
        warnings.push(`${file.path}: ${errorMessage(error)}`);
        continue;
      }
      const parsed = parseCaseFile(id, file.path, raw);
      warnings.push(...parsed.errors);
      items.push(...parsed.cases.map(toSummary));
    }
  }
  return { items, warnings };
}

export async function readCase(
  config: ConsoleConfig,
  requirement: string,
  file: string,
  id: string,
): Promise<ProductCaseDetail> {
  const prefix = `${config.productDirs.cases}/${requirement}/`;
  if (
    !file.startsWith(prefix) ||
    !(file.endsWith('.yaml') || file.endsWith('.yml'))
  ) {
    throw new HttpError(400, 'invalid_path', 'invalid case file');
  }
  let raw: string;
  try {
    const absolute = await resolveProductFile(config.productRoot, file);
    await assertRegularFile(absolute);
    raw = await readFile(absolute, 'utf8');
  } catch (error) {
    if (error instanceof HttpError && error.code === 'not_found') {
      throw new HttpError(404, 'case_file_not_found', `case file not found: ${file}`);
    }
    throw error;
  }
  const parsed = parseCaseFile(requirement, file, raw);
  const found = parsed.cases.find((item) => item.id === id);
  if (!found) {
    throw new HttpError(404, 'case_not_found', `case not found: ${id}`);
  }
  return found;
}
