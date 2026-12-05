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
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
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
  source: 'shipped' | 'overlay';
  editable: boolean;
}

export interface RuleSaveRequest {
  rule: Record<string, unknown>;
  confirmDowngrade?: boolean;
}

export interface RuleRoots {
  shipped: string;
  overlay: string;
}

type RuleSource = RuleView['source'];

interface RuleEntry {
  view: RuleView;
  path: string;
}

const SCOPES = ['global', 'domain', 'project', 'user'];
const WRITABLE_SCOPES = new Set(['project', 'user']);
const SCOPE_RANK: Record<string, number> = {
  global: 0,
  domain: 1,
  project: 2,
  user: 3,
};
const RULE_TYPES = new Set([
  'mandatory',
  'default',
  'supplementary',
  'forbidden',
]);

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function optionalStrings(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.map(String) : undefined;
}

function resolveRoots(
  config: ConsoleConfig,
  override?: string | RuleRoots,
): RuleRoots {
  if (!override) {
    return { shipped: config.rulesRoot, overlay: config.rulesOverlay };
  }
  if (typeof override === 'string') {
    return { shipped: override, overlay: override };
  }
  return override;
}

function rootList(roots: RuleRoots): { root: string; source: RuleSource }[] {
  const shipped = resolve(roots.shipped);
  const overlay = resolve(roots.overlay);
  if (shipped === overlay) {
    return [{ root: shipped, source: 'overlay' }];
  }
  return [
    { root: shipped, source: 'shipped' },
    { root: overlay, source: 'overlay' },
  ];
}

function displayPath(
  config: ConsoleConfig,
  root: string,
  candidate: string,
): string {
  const inRepo = relative(config.pluginRoot, candidate);
  if (inRepo && !inRepo.startsWith('..') && !isAbsolute(inRepo)) {
    return inRepo;
  }
  return join(basename(root), relative(root, candidate));
}

function ruleView(
  data: Record<string, unknown>,
  file: string,
  source: RuleSource,
): RuleView {
  if (typeof data.id !== 'string' || !data.id) {
    throw new HttpError(422, 'invalid_rule_file', file);
  }
  const type = typeof data.type === 'string' ? data.type : '';
  return {
    id: data.id,
    name: typeof data.name === 'string' ? data.name : '',
    scope: typeof data.scope === 'string' ? data.scope : '',
    type,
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
    source,
    editable: source === 'overlay' || type !== 'mandatory',
  };
}

function entryKey(view: RuleView): string {
  return `${view.scope}\u0000${view.id}`;
}

async function loadRootEntries(
  config: ConsoleConfig,
  root: string,
  source: RuleSource,
): Promise<RuleEntry[]> {
  const entries: RuleEntry[] = [];
  for (const scope of SCOPES) {
    const directory = join(root, scope);
    let names: string[];
    try {
      names = await readdir(directory);
    } catch {
      continue;
    }
    for (const name of names.filter((entry) => entry.endsWith('.yaml')).sort()) {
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
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new HttpError(422, 'invalid_rule_file', path);
      }
      const view = ruleView(data, displayPath(config, root, path), source);
      view.scope = view.scope || scope;
      entries.push({ view, path });
    }
  }
  return entries;
}

async function listRuleEntries(
  config: ConsoleConfig,
  override?: string | RuleRoots,
): Promise<RuleEntry[]> {
  const roots = resolveRoots(config, override);
  const entries: RuleEntry[] = [];
  for (const { root, source } of rootList(roots)) {
    entries.push(...(await loadRootEntries(config, root, source)));
  }

  const overlayIds = new Set(
    entries
      .filter((entry) => entry.view.source === 'overlay')
      .map((entry) => entry.view.id),
  );
  for (const entry of entries) {
    if (entry.view.source === 'shipped' && overlayIds.has(entry.view.id)) {
      entry.view.editable = false;
    }
  }

  entries.sort(
    (a, b) =>
      (SCOPE_RANK[a.view.scope] ?? -1) - (SCOPE_RANK[b.view.scope] ?? -1) ||
      a.view.id.localeCompare(b.view.id) ||
      (a.view.source === b.view.source ? 0 : a.view.source === 'shipped' ? -1 : 1),
  );
  return entries;
}

function findEntry(entries: RuleEntry[], id: string): RuleEntry | undefined {
  return entries
    .filter((entry) => entry.view.id === id)
    .sort(
      (a, b) =>
        (SCOPE_RANK[b.view.scope] ?? -1) -
          (SCOPE_RANK[a.view.scope] ?? -1) ||
        (a.view.source === b.view.source ? 0 : a.view.source === 'overlay' ? -1 : 1),
    )[0];
}

function overrideScope(scope: string): string | null {
  if (scope === 'global' || scope === 'domain') {
    return 'project';
  }
  if (scope === 'project') {
    return 'user';
  }
  return null;
}

export async function listRules(
  config: ConsoleConfig,
  override?: string | RuleRoots,
): Promise<RuleView[]> {
  return (await listRuleEntries(config, override)).map((entry) => entry.view);
}

export async function getRule(
  config: ConsoleConfig,
  id: string,
  override?: string | RuleRoots,
): Promise<RuleView> {
  const entry = findEntry(await listRuleEntries(config, override), id);
  if (!entry) {
    throw new HttpError(404, 'rule_not_found', `rule not found: ${id}`);
  }
  return entry.view;
}

export async function effectiveRules(
  config: ConsoleConfig,
  override?: string | RuleRoots,
): Promise<{ selected: RuleView[]; conflicts: string[] }> {
  const roots = resolveRoots(config, override);
  const entries = await listRuleEntries(config, override);
  const byKey = new Map(entries.map((entry) => [entryKey(entry.view), entry]));
  const result = await selectRules(
    config,
    rootList(roots).map((item) => item.root),
  );
  const selected = result.selected.map((raw) => {
    if (!raw || typeof raw !== 'object') {
      throw new HttpError(422, 'invalid_rule', 'selected rule is not an object');
    }
    const record = raw as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id : '';
    const scope = typeof record.scope === 'string' ? record.scope : '';
    const entry = byKey.get(`${scope}\u0000${id}`);
    const view = ruleView(
      record,
      entry?.view.file ?? '',
      entry?.view.source ?? 'shipped',
    );
    if (entry) {
      view.editable = entry.view.editable;
    }
    return view;
  });
  return { selected, conflicts: result.conflicts };
}

export async function saveRule(
  config: ConsoleConfig,
  request: RuleSaveRequest,
  override?: string | RuleRoots,
): Promise<{ ok: true; rule: RuleView } | { ok: false; conflicts: string[] }> {
  const raw = request?.rule;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'invalid_rule', 'rule must be an object');
  }
  const record: Record<string, unknown> = { ...raw };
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

  const roots = resolveRoots(config, override);
  const entries = await listRuleEntries(config, override);
  const existing = findEntry(entries, id);
  const guard = checkMandatoryGuard(
    existing?.view,
    record,
    request.confirmDowngrade === true,
  );
  if (guard.length > 0) {
    return { ok: false, conflicts: guard };
  }

  let targetScope = scope;
  if (existing && existing.view.source === 'shipped') {
    if (existing.view.type === 'mandatory') {
      return {
        ok: false,
        conflicts: [
          `cannot override mandatory shipped rule ${existing.view.id}; ` +
            'change the rule source or request a maintained exception',
        ],
      };
    }
    const sourceRank = SCOPE_RANK[existing.view.scope] ?? -1;
    if ((SCOPE_RANK[scope] ?? -1) <= sourceRank) {
      const next = overrideScope(existing.view.scope);
      if (!next) {
        return {
          ok: false,
          conflicts: [
            `cannot create an override for shipped ${existing.view.scope} rule ${id}`,
          ],
        };
      }
      targetScope = next;
    }
    if (targetScope === existing.view.scope) {
      return {
        ok: false,
        conflicts: [`cannot override shipped rule ${id} in the same scope`],
      };
    }
    record.scope = targetScope;
  } else if (existing) {
    if (scope !== existing.view.scope) {
      return {
        ok: false,
        conflicts: [`cannot change rule scope for ${id}`],
      };
    }
    targetScope = existing.view.scope;
  } else if (!WRITABLE_SCOPES.has(scope)) {
    return {
      ok: false,
      conflicts: [
        `new rules must use a writable scope (project or user); ` +
          `${scope} is shipped read-only`,
      ],
    };
  }

  const targetRoot = roots.overlay;
  const targetFile = join(targetRoot, targetScope, `${id}.yaml`);
  const relativeToRoot = relative(targetRoot, targetFile);
  if (relativeToRoot.startsWith('..') || relativeToRoot === '') {
    throw new HttpError(400, 'invalid_rule', 'rule file escapes rules root');
  }

  const tempBase = await mkdtemp(join(tmpdir(), 'atd-rules-validate-'));
  const tempOverlay = join(tempBase, 'rules');
  try {
    try {
      await cp(roots.overlay, tempOverlay, { recursive: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      await mkdir(tempOverlay, { recursive: true });
    }
    const tempTarget = join(tempOverlay, targetScope, `${id}.yaml`);
    await mkdir(dirname(tempTarget), { recursive: true });
    await writeFile(tempTarget, stringifyYaml(record), 'utf8');

    const sameRoot =
      resolve(roots.shipped) === resolve(roots.overlay);
    const validationRoots = sameRoot
      ? [tempOverlay]
      : [roots.shipped, tempOverlay];
    const validation = await selectRules(config, validationRoots);
    if (validation.conflicts.length > 0) {
      return { ok: false, conflicts: validation.conflicts };
    }

    await mkdir(dirname(targetFile), { recursive: true });
    const temporary = `${targetFile}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(temporary, stringifyYaml(record), 'utf8');
    await rename(temporary, targetFile);
    return {
      ok: true,
      rule: ruleView(
        record,
        displayPath(config, targetRoot, targetFile),
        'overlay',
      ),
    };
  } finally {
    await rm(tempBase, { recursive: true, force: true });
  }
}

export async function setRuleEnabled(
  config: ConsoleConfig,
  id: string,
  enabled: boolean,
  override?: string | RuleRoots,
): Promise<{ ok: true; rule: RuleView } | { ok: false; conflicts: string[] }> {
  const entry = findEntry(await listRuleEntries(config, override), id);
  if (!entry) {
    throw new HttpError(404, 'rule_not_found', `rule not found: ${id}`);
  }
  let raw: Record<string, unknown>;
  try {
    raw = (await parseYaml(await readFile(entry.path, 'utf8'))) as Record<
      string,
      unknown
    >;
  } catch {
    throw new HttpError(422, 'invalid_rule_file', entry.path);
  }
  raw.enabled = enabled;
  return saveRule(config, { rule: raw }, override);
}
