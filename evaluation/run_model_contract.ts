#!/usr/bin/env node
/** 校验录制的模型/代理响应是否符合产物契约。 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse as parseYaml } from 'yaml';

import { validateModelOutput } from '../tools/atd/model_output.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

type Obj = Record<string, unknown>;

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asObj(value: unknown): Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Obj)
    : {};
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function runContract(
  manifestPath: string,
  responsesDir: string | null = null,
): Obj {
  const manifest = asObj(parseYaml(readFileSync(manifestPath, 'utf8')));
  let resolvedDir: string;
  if (responsesDir === null) {
    const configured = manifest['responses_dir'];
    resolvedDir =
      configured !== undefined && configured !== null && String(configured)
        ? join(dirname(manifestPath), String(configured))
        : join(dirname(manifestPath), 'recorded');
  } else {
    resolvedDir = responsesDir;
  }

  const errors: string[] = [];
  const results: Obj[] = [];
  const listed = new Set<string>();

  for (const rawEntry of list(manifest['responses'])) {
    const entry = asObj(rawEntry);
    const name = entry['file'];
    if (!name) {
      errors.push('manifest response missing file');
      continue;
    }
    const fileName = String(name);
    listed.add(fileName);
    const path = join(resolvedDir, fileName);
    if (!isFile(path)) {
      errors.push(`missing response: ${fileName}`);
      continue;
    }
    const artifactType =
      entry['artifact_type'] === undefined || entry['artifact_type'] === null
        ? null
        : String(entry['artifact_type']);
    const result = validateModelOutput(path, artifactType) as unknown as Obj;
    result['artifact_type'] = entry['artifact_type'];
    results.push(result);
    if (result['status'] !== 'pass') {
      for (const error of list(result['errors'])) {
        errors.push(`${fileName}: ${String(error)}`);
      }
    }
  }

  let directoryEntries: string[] = [];
  try {
    directoryEntries = readdirSync(resolvedDir);
  } catch {
    directoryEntries = [];
  }
  for (const name of directoryEntries.sort()) {
    if (!name.endsWith('.json')) continue;
    if (!listed.has(name)) errors.push(`unlisted response: ${name}`);
  }

  return {
    status: errors.length === 0 ? 'pass' : 'fail',
    provenance: manifest['provenance'],
    live_model_verified: Boolean(manifest['live_model_verified']),
    agent: manifest['agent'],
    validated: results.length,
    results,
    errors,
  };
}

function main(argv: string[]): number {
  let manifestPath = join(ROOT, 'evaluation', 'model-fixtures', 'manifest.yaml');
  let responsesDir: string | null = null;
  let out: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '-h' || flag === '--help') {
      console.log(
        'usage: run_model_contract.ts [--manifest MANIFEST] ' +
          '[--responses-dir DIR] [--out OUT]',
      );
      return 0;
    }
    if (flag === '--manifest') {
      const value = argv[index + 1];
      if (value === undefined) return 2;
      manifestPath = value;
      index += 1;
    } else if (flag.startsWith('--manifest=')) {
      manifestPath = flag.slice('--manifest='.length);
    } else if (flag === '--responses-dir') {
      const value = argv[index + 1];
      if (value === undefined) return 2;
      responsesDir = value;
      index += 1;
    } else if (flag.startsWith('--responses-dir=')) {
      responsesDir = flag.slice('--responses-dir='.length);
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

  const report = runContract(manifestPath, responsesDir);
  const text = JSON.stringify(report, null, 2);
  if (out) writeFileSync(out, text + '\n', 'utf8');
  console.log(text);
  return report['status'] === 'pass' ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
