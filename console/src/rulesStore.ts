import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';
import { selectRules } from './toolPlane.js';

export interface RuleView {
  id: string;
  name: string;
  scope: string;
  type: string;
  priority: number;
  category: string;
  enabled: boolean;
  version: string;
  condition: string[];
  instruction: string[];
  validation: string[];
  overrides?: string[];
  terms?: string[];
  artifactTypes?: string[];
  file: string;
}

const SCOPES = ['global', 'domain', 'project', 'user'];

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function optionalStrings(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.map(String) : undefined;
}

function ruleView(data: Record<string, unknown>, file: string): RuleView {
  if (typeof data.id !== 'string' || !data.id) {
    throw new HttpError(422, 'invalid_rule_file', file);
  }
  return {
    id: data.id,
    name: typeof data.name === 'string' ? data.name : '',
    scope: typeof data.scope === 'string' ? data.scope : '',
    type: typeof data.type === 'string' ? data.type : '',
    priority: typeof data.priority === 'number' ? data.priority : 0,
    category: typeof data.category === 'string' ? data.category : '',
    enabled: data.enabled !== false,
    version: String(data.version ?? ''),
    condition: asStrings(data.condition),
    instruction: asStrings(data.instruction),
    validation: asStrings(data.validation),
    overrides: optionalStrings(data.overrides),
    terms: optionalStrings(data.terms),
    artifactTypes: optionalStrings(data.artifact_types),
    file,
  };
}

export async function listRules(config: ConsoleConfig): Promise<RuleView[]> {
  const rules: RuleView[] = [];
  for (const scope of SCOPES) {
    const directory = join(config.repoRoot, 'rules', scope);
    let entries: string[];
    try {
      entries = await readdir(directory);
    } catch {
      continue;
    }
    for (const name of entries.filter((entry) => entry.endsWith('.yaml')).sort()) {
      const path = join(directory, name);
      let data: Record<string, unknown>;
      try {
        data = (await parseYaml(await readFile(path, 'utf8'))) as Record<
          string,
          unknown
        >;
      } catch {
        throw new HttpError(422, 'invalid_rule_file', path);
      }
      if (!data || typeof data !== 'object') {
        throw new HttpError(422, 'invalid_rule_file', path);
      }
      const view = ruleView(data, relative(config.repoRoot, path));
      rules.push({ ...view, scope: view.scope || scope });
    }
  }
  rules.sort(
    (a, b) =>
      SCOPES.indexOf(a.scope) - SCOPES.indexOf(b.scope) ||
      a.id.localeCompare(b.id),
  );
  return rules;
}

export async function getRule(
  config: ConsoleConfig,
  id: string,
): Promise<RuleView> {
  const rule = (await listRules(config)).find((item) => item.id === id);
  if (!rule) {
    throw new HttpError(404, 'rule_not_found', `rule not found: ${id}`);
  }
  return rule;
}

export async function effectiveRules(
  config: ConsoleConfig,
  rulesRoot = join(config.repoRoot, 'rules'),
): Promise<{ selected: RuleView[]; conflicts: string[] }> {
  const result = await selectRules(config, rulesRoot);
  const existing = new Map(
    (await listRules(config)).map((rule) => [rule.id, rule]),
  );
  const selected = result.selected.map((raw) => {
    if (!raw || typeof raw !== 'object') {
      throw new HttpError(422, 'invalid_rule', 'selected rule is not an object');
    }
    const record = raw as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id : '';
    const base = existing.get(id);
    const view = ruleView(record, base?.file ?? '');
    return { ...view, scope: view.scope || base?.scope || '' };
  });
  return { selected, conflicts: result.conflicts };
}
