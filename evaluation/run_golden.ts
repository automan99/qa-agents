#!/usr/bin/env node
/** 运行确定性黄金语料检查。 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse as parseYaml } from 'yaml';

import { buildDocumentDiffIr, diffDocuments } from '../tools/atd/doc_diff.js';
import { buildDocumentIr, extractText } from '../tools/atd/documents.js';
import { validateArtifact } from '../tools/atd/validate.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMAS = join(ROOT, 'schemas');
const CREATED_AT = '2026-12-04T00:00:00Z';

type Obj = Record<string, unknown>;

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asObj(value: unknown): Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Obj)
    : {};
}

function pyStr(value: unknown): string {
  return value === null || value === undefined ? 'None' : String(value);
}

function pyRepr(value: unknown): string {
  return typeof value === 'string' ? `'${value}'` : pyStr(value);
}

export interface SampleResult {
  sampleId: string;
  detail: Obj;
  errors: string[];
}

export function checkDesign(entry: Obj, base: string): SampleResult {
  const sampleId = pyStr(entry['id']);
  const path = join(base, pyStr(entry['path']));
  const errors: string[] = [];
  let text = '';
  let dataFormat = '';
  let warnings: string[] = [];
  try {
    [text, dataFormat, warnings] = extractText(path);
  } catch {
    return {
      sampleId,
      detail: { status: 'fail' },
      errors: [`${sampleId}: missing ${path}`],
    };
  }
  if (!text.trim()) {
    errors.push(`${sampleId}: no extractable text (${dataFormat})`);
  }
  const artifact = buildDocumentIr(
    path,
    sampleId,
    'v1',
    'UNKNOWN',
    'UNKNOWN',
    CREATED_AT,
  );
  errors.push(
    ...validateArtifact(
      artifact,
      join(SCHEMAS, 'document-ir.schema.json'),
      SCHEMAS,
    ).map((error) => `${sampleId}: ${error}`),
  );
  const expectations = asObj(entry['expectations']);
  const minSections = Math.trunc(
    Number(expectations['min_sections'] ?? entry['min_sections'] ?? 1),
  );
  const sections = list(artifact['sections']);
  if (sections.length < minSections) {
    errors.push(`${sampleId}: ${sections.length} sections < ${minSections}`);
  }
  const lowered = text.toLowerCase();
  for (const term of list(expectations['required_terms'])) {
    if (!lowered.includes(pyStr(term).toLowerCase())) {
      errors.push(`${sampleId}: missing expected term ${pyRepr(term)}`);
    }
  }
  for (const number of list(expectations['required_numbers'])) {
    if (!text.includes(pyStr(number))) {
      errors.push(`${sampleId}: missing expected number ${pyRepr(number)}`);
    }
  }
  const acceptance = text
    .split(/\r?\n/)
    .filter((line) => /^\s*\d+\./.test(line)).length;
  const minAcceptance = Math.trunc(
    Number(expectations['min_acceptance_criteria'] ?? 0),
  );
  if (acceptance < minAcceptance) {
    errors.push(
      `${sampleId}: ${acceptance} acceptance criteria < ${minAcceptance}`,
    );
  }
  return {
    sampleId,
    detail: {
      status: errors.length === 0 ? 'pass' : 'fail',
      format: artifact['format'],
      sections: sections.length,
      acceptance_criteria: acceptance,
      warnings,
    },
    errors,
  };
}

export function checkChange(entry: Obj, base: string): SampleResult {
  const sampleId = pyStr(entry['id']);
  const oldPath = join(base, pyStr(entry['old_path']));
  const newPath = join(base, pyStr(entry['new_path']));
  const errors: string[] = [];
  for (const path of [oldPath, newPath]) {
    try {
      readFileSync(path);
    } catch {
      errors.push(`${sampleId}: missing ${path}`);
    }
  }
  if (errors.length > 0) {
    return { sampleId, detail: { status: 'fail' }, errors };
  }

  const [oldText] = extractText(oldPath);
  const [newText] = extractText(newPath);
  if (oldText === newText) {
    errors.push(`${sampleId}: change pair has identical text`);
  }
  const expectations = asObj(entry['expectations']);
  const oldLower = oldText.toLowerCase();
  const newLower = newText.toLowerCase();
  for (const term of list(expectations['new_terms'])) {
    if (!newLower.includes(pyStr(term).toLowerCase())) {
      errors.push(
        `${sampleId}: new document missing expected term ${pyRepr(term)}`,
      );
    }
  }
  for (const term of list(expectations['removed_terms'])) {
    if (!oldLower.includes(pyStr(term).toLowerCase())) {
      errors.push(
        `${sampleId}: old document missing removed term ${pyRepr(term)}`,
      );
    }
    if (newLower.includes(pyStr(term).toLowerCase())) {
      errors.push(`${sampleId}: removed term ${pyRepr(term)} still present`);
    }
  }
  const diff = diffDocuments(oldText, newText);
  for (const section of list(expectations['changed_sections'])) {
    const wanted = pyStr(section).toLowerCase();
    if (
      !diff.changes.some((change) =>
        pyStr(change.section).toLowerCase().includes(wanted),
      )
    ) {
      errors.push(
        `${sampleId}: no change in expected section ${pyRepr(section)}`,
      );
    }
  }
  const artifact = buildDocumentDiffIr(
    oldText,
    newText,
    sampleId,
    'v1',
    'v2',
    'UNKNOWN',
    'UNKNOWN',
    CREATED_AT,
  );
  errors.push(
    ...validateArtifact(
      artifact,
      join(SCHEMAS, 'document-diff-ir.schema.json'),
      SCHEMAS,
    ).map((error) => `${sampleId}: ${error}`),
  );
  const minChanges = Math.trunc(
    Number(expectations['min_changes'] ?? entry['min_changes'] ?? 1),
  );
  if (diff.changes.length < minChanges) {
    errors.push(`${sampleId}: ${diff.changes.length} changes < ${minChanges}`);
  }
  return {
    sampleId,
    detail: {
      status: errors.length === 0 ? 'pass' : 'fail',
      changes: diff.changes.length,
    },
    errors,
  };
}

export function runCorpus(corpusPath: string): Obj {
  const corpus = asObj(parseYaml(readFileSync(corpusPath, 'utf8')));
  const base = dirname(corpusPath);
  const samples = list(corpus['samples']);
  const details: Obj = {};
  const errors: string[] = [];
  const counts = { design: 0, change: 0 };
  let documents = 0;

  for (const rawEntry of samples) {
    const entry = asObj(rawEntry);
    const kind = entry['kind'];
    let result: SampleResult;
    if (kind === 'design') {
      counts.design += 1;
      documents += 1;
      result = checkDesign(entry, base);
    } else if (kind === 'change') {
      counts.change += 1;
      documents += 2;
      result = checkChange(entry, base);
    } else if (kind === 'automation') {
      // 自动化样本由 evaluation/run_golden_eval.ts 评估，不属于文档语料。
      continue;
    } else {
      errors.push(
        `${pyStr(entry['id'] ?? '<unknown>')}: unknown kind ${pyRepr(kind)}`,
      );
      continue;
    }
    details[result.sampleId] = result.detail;
    errors.push(...result.errors);
  }

  return {
    status: errors.length === 0 ? 'pass' : 'fail',
    corpus: corpusPath,
    samples: counts.design + counts.change,
    documents,
    design_samples: counts.design,
    change_samples: counts.change,
    details,
    errors,
  };
}

function main(argv: string[]): number {
  let corpusPath = join(ROOT, 'evaluation', 'golden-dataset', 'corpus.yaml');
  let out: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '-h' || flag === '--help') {
      console.log('usage: run_golden.ts [--corpus CORPUS] [--out OUT]');
      return 0;
    }
    if (flag === '--corpus') {
      const value = argv[index + 1];
      if (value === undefined) return 2;
      corpusPath = value;
      index += 1;
    } else if (flag.startsWith('--corpus=')) {
      corpusPath = flag.slice('--corpus='.length);
    } else if (flag === '--out') {
      const value = argv[index + 1];
      if (value === undefined) return 2;
      out = value;
      index += 1;
    } else if (flag.startsWith('--out=')) {
      out = flag.slice('--out='.length);
    } else {
      return 2;
    }
  }

  const report = runCorpus(corpusPath);
  const text = JSON.stringify(report, null, 2);
  if (out) {
    writeFileSync(out, text + '\n', 'utf8');
  }
  console.log(text);
  return report['status'] === 'pass' ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
