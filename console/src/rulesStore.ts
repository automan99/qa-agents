import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';
import { assertId } from './paths.js';
import { checkMandatoryGuard } from './ruleGuard.js';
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
const RULE_TYPES = new Set([
  'mandatory',
  'default',
  'supplementary',
  'forbidden',
]);

export interface RuleSaveRequest {
  rule: Record<string, unknown>;
  confirmDowngrade?: boolean;
}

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

export async function listRules(
  config: ConsoleConfig,
  rulesRoot = join(config.repoRoot, 'rules'),
): Promise<RuleView[]> {
  const rules: RuleView[] = [];
  for (const scope of SCOPES) {
    const directory = join(rulesRoot, scope);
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
  rulesRoot = join(config.repoRoot, 'rules'),
): Promise<RuleView> {
  const rule = (await listRules(config, rulesRoot)).find(
    (item) => item.id === id,
  );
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

export async function saveRule(
  config: ConsoleConfig,
  request: RuleSaveRequest,
  rulesRoot = join(config.repoRoot, 'rules'),
): Promise<{ ok: true; rule: RuleView } | { ok: false; conflicts: string[] }> {
  const raw = request?.rule;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'invalid_rule', 'rule must be an object');
  }
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id : '';
  assertId(id, 'ruleId');
  const scope = typeof record.scope === 'string' ? record.scope : '';
  if (!SCOPES.includes(scope)) {
    throw new HttpError(400, 'invalid_rule', 'invalid rule scope');
  }
  const type = typeof record.type === 'string' ? record.type : '';
  if (!RULE_TYPES.has(type)) {
    throw new HttpError(400, 'invalid_rule', 'invalid rule type');
  }
  if ('priority' in record && !Number.isInteger(record.priority)) {
    throw new HttpError(400, 'invalid_rule', 'priority must be an integer');
  }

  const existingRules = await listRules(config, rulesRoot);
  const existing = existingRules.find((rule) => rule.id === id);
  if (existing && existing.scope !== scope) {
    return {
      ok: false,
      conflicts: [`cannot change rule scope for ${id}`],
    };
  }
  const guard = checkMandatoryGuard(
    existing,
    record,
    request.confirmDowngrade === true,
  );
  if (guard.length > 0) {
    return { ok: false, conflicts: guard };
  }

  const targetFile = existing
    ? resolve(config.repoRoot, existing.file)
    : join(rulesRoot, scope, `${id}.yaml`);
  const relativeToRoot = relative(rulesRoot, targetFile);
  if (relativeToRoot.startsWith('..') || relativeToRoot === '') {
    throw new HttpError(400, 'invalid_rule', 'rule file escapes rules root');
  }

  const tempBase = await mkdtemp(join(tmpdir(), 'atd-rules-validate-'));
  const tempRules = join(tempBase, 'rules');
  try {
    await cp(rulesRoot, tempRules, { recursive: true });
    const tempTarget = join(tempRules, relativeToRoot);
    await mkdir(dirname(tempTarget), { recursive: true });
    await writeFile(tempTarget, stringifyYaml(record), 'utf8');

    const validation = await selectRules(config, tempRules);
    if (validation.conflicts.length > 0) {
      return { ok: false, conflicts: validation.conflicts };
    }

    await mkdir(dirname(targetFile), { recursive: true });
    const temporary = `${targetFile}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(temporary, stringifyYaml(record), 'utf8');
    await rename(temporary, targetFile);
    return {
      ok: true,
      rule: ruleView(record, relative(config.repoRoot, targetFile)),
    };
  } finally {
    await rm(tempBase, { recursive: true, force: true });
  }
}

export async function setRuleEnabled(
  config: ConsoleConfig,
  id: string,
  enabled: boolean,
  rulesRoot = join(config.repoRoot, 'rules'),
): Promise<{ ok: true; rule: RuleView } | { ok: false; conflicts: string[] }> {
  const existing = (await listRules(config, rulesRoot)).find(
    (rule) => rule.id === id,
  );
  if (!existing) {
    throw new HttpError(404, 'rule_not_found', `rule not found: ${id}`);
  }
  const file = resolve(config.repoRoot, existing.file);
  let raw: Record<string, unknown>;
  try {
    raw = (await parseYaml(await readFile(file, 'utf8'))) as Record<
      string,
      unknown
    >;
  } catch {
    throw new HttpError(422, 'invalid_rule_file', file);
  }
  raw.enabled = enabled;
  return saveRule(config, { rule: raw }, rulesRoot);
}
