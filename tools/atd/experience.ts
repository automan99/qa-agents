/** 加载并选择本地经验资产，但不复制历史用例。 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

import { isDict, pyStr } from './common.js';

export const ALLOWED_REUSE_POLICIES = new Set([
  'pattern_only',
  'heuristic_only',
  'reference_only',
]);

type JsonObject = Record<string, unknown>;

function walkYaml(root: string): string[] {
  const results: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.endsWith('.yaml')) results.push(full);
    }
  }
  return results.sort();
}

export function loadExperience(root: string): JsonObject[] {
  if (!existsSync(root) || !statSync(root).isDirectory()) return [];
  const experiences: JsonObject[] = [];
  for (const path of walkYaml(root)) {
    let data: unknown;
    try {
      data = parseYaml(readFileSync(path, 'utf8'));
    } catch {
      continue;
    }
    if (isDict(data) && data['id']) {
      experiences.push(data);
    }
  }
  return experiences;
}

function requirementText(requirements: unknown[]): string {
  const parts: string[] = [];
  for (const requirement of requirements) {
    if (!isDict(requirement)) continue;
    const title = 'title' in requirement ? requirement['title'] : '';
    const description =
      'description' in requirement ? requirement['description'] : '';
    parts.push(pyStr(title));
    parts.push(pyStr(description));
    const criteria = requirement['acceptance_criteria'];
    const list = Array.isArray(criteria) ? criteria : [];
    for (const criterion of list) {
      parts.push(pyStr(criterion));
    }
  }
  return parts.join(' ').toLowerCase();
}

export function selectExperience(
  requirements: unknown[],
  experiences: unknown[],
): JsonObject[] {
  const text = requirementText(requirements);
  const selected: JsonObject[] = [];
  for (const experience of experiences) {
    if (!isDict(experience)) continue;
    const status = 'status' in experience ? experience['status'] : 'active';
    if (status !== 'active') continue;
    if (!ALLOWED_REUSE_POLICIES.has(String(experience['reuse_policy']))) {
      continue;
    }
    const applicability = experience['applicability'];
    const rawTerms = Array.isArray(applicability) ? applicability : [];
    const terms = rawTerms
      .map((term) => String(term).trim().toLowerCase())
      .filter((term) => term.length > 0);
    const matched = terms.filter((term) => text.includes(term));
    if (matched.length === 0) continue;
    const item: JsonObject = { ...experience };
    item['matched_terms'] = matched;
    delete item['test_cases'];
    selected.push(item);
  }
  return selected;
}
