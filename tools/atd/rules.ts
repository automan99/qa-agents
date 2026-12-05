/** 规则加载、选择、校验与可机器检查的合规验证（Python rules.py 的 TS 移植）。 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse as parseYaml } from 'yaml';

import { isDict, pyFloatRepr, pyJsonDumps, pyRepr } from './common.js';
import { computeIntentHash, pyEqual } from './coverage.js';

export type Obj = Record<string, any>;
type Validator = (rule: Obj, artifacts: Obj) => string[];

export const REQUIRED_FIELDS = ['id', 'name', 'scope', 'type', 'instruction'] as const;
export const RULE_TYPES = new Set(['mandatory', 'default', 'supplementary', 'forbidden']);
export const SCOPES = ['global', 'domain', 'project', 'user'] as const;
export const SCOPE_RANK: Record<string, number> = {
  global: 0,
  domain: 1,
  project: 2,
  user: 3,
};
export const RISK_LEVELS = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const _HIGH_RISK = new Set(['HIGH', 'CRITICAL']);
// 已处置：covered/not_applicable/waived 为终态，pending 为显式延期处置。
const _DISPOSITIONED_STATUSES = new Set([
  'covered',
  'not_applicable',
  'waived',
  'pending',
]);
// 终态：用例级证据闭环；pending 不算闭环。
const _TERMINAL_STATUSES = new Set(['covered', 'not_applicable', 'waived']);

/* ------------------------------------------------------------------ */
/* Python 语义辅助                                                      */
/* ------------------------------------------------------------------ */

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Python 真值判断（None/0/""/空容器/False 为假）。 */
function truthy(value: any): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (value === true) return true;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

/** Python 的 `dict.get(key, default)`：仅在键缺失时返回默认值。 */
function getOr(obj: Obj, key: string, fallback: any): any {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : fallback;
}

/** Python `str(value)` 的近似。 */
function pyStr(value: any): string {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : String(value);
  }
  return pyRepr(value);
}

/** Python `bool(value)` 语义下取第一个真值，否则返回最后一个候选。 */
function firstTruthy(...values: any[]): any {
  for (const value of values.slice(0, -1)) {
    if (truthy(value)) return value;
  }
  return values[values.length - 1];
}

/** Python `isinstance(value, int)`（布尔值也算 int）。 */
function isPyInt(value: any): boolean {
  return (
    (typeof value === 'number' && Number.isInteger(value)) ||
    typeof value === 'boolean'
  );
}

/** Python `isinstance(value, str) and value` 风格的判断。 */
function nonEmptyString(value: any): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Python 的 `_non_empty`：None 为假，空容器为假，其余（含 0）为真。 */
function nonEmpty(value: any): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string' || Array.isArray(value)) {
    return value.length > 0;
  }
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

/** Python `_expected_list`：只接受 list。 */
function expectedList(value: any): any[] {
  return Array.isArray(value) ? value : [];
}

/** Python `for item in value`：list 取元素，str 取字符，dict 取键。 */
function pyIter(value: any): any[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return [...value];
  if (isDict(value)) return Object.keys(value);
  return [];
}

/** Python `hasattr(dict, key)`（只看自有键）。 */
function hasOwn(obj: Obj, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function walkFiles(root: string, extensions: string[]): string[] {
  const found: string[] = [];
  const visit = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
        found.push(full);
      }
    }
  };
  visit(root);
  found.sort();
  return found;
}

/* ------------------------------------------------------------------ */
/* 规则加载与校验                                                       */
/* ------------------------------------------------------------------ */

export function loadRules(root: string): Obj[] {
  let paths: string[];
  if (isFile(root)) {
    paths = [root];
  } else if (existsSync(root)) {
    paths = walkFiles(root, ['.yaml']);
  } else {
    return [];
  }

  const rules: Obj[] = [];
  for (const path of paths) {
    let data: unknown;
    try {
      data = parseYaml(readFileSync(path, 'utf8'));
    } catch {
      continue;
    }
    if (isDict(data) && truthy(data['id'])) {
      rules.push(data);
    }
  }
  return rules;
}

export function validateRules(rules: any[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const rule of rules) {
    if (!isDict(rule)) {
      errors.push('规则不是对象');
      continue;
    }
    const ruleId = getOr(rule, 'id', '<unknown>');
    for (const field of REQUIRED_FIELDS) {
      if (!truthy(rule[field])) {
        errors.push(`${pyStr(ruleId)}：缺少 ${field}`);
      }
    }
    if (
      typeof rule['type'] !== 'string' ||
      !RULE_TYPES.has(rule['type'])
    ) {
      errors.push(`${pyStr(ruleId)}：type 非法 ${pyRepr(rule['type'])}`);
    }
    const key = `${pyStr(rule['scope'])}\u0000${pyStr(ruleId)}`;
    if (seen.has(key)) {
      errors.push(`作用域内规则 ID 重复：${pyStr(ruleId)}`);
    }
    seen.add(key);
    if (hasOwn(rule, 'priority') && !isPyInt(rule['priority'])) {
      errors.push(`${pyStr(ruleId)}：priority 必须是整数`);
    }
    if (hasOwn(rule, 'overrides') && !Array.isArray(rule['overrides'])) {
      errors.push(`${pyStr(ruleId)}：overrides 必须是列表`);
    }
    if (hasOwn(rule, 'risk_tiers')) {
      const tiers = rule['risk_tiers'];
      if (!Array.isArray(tiers) || tiers.length === 0) {
        errors.push(`${pyStr(ruleId)}：risk_tiers 必须是非空列表`);
      } else if (
        tiers.some((tier) => !RISK_LEVELS.includes(pyStr(tier).toUpperCase()))
      ) {
        errors.push(`${pyStr(ruleId)}：risk_tiers 含非法风险层`);
      }
    }
    if (hasOwn(rule, 'schema_versions')) {
      const versions = rule['schema_versions'];
      if (
        !Array.isArray(versions) ||
        versions.length === 0 ||
        versions.some(
          (version) => typeof version !== 'string' || version.length === 0,
        )
      ) {
        errors.push(`${pyStr(ruleId)}：schema_versions 必须是非空字符串列表`);
      }
    }
    if (
      hasOwn(rule, 'severity') &&
      (typeof rule['severity'] !== 'string' || rule['severity'].length === 0)
    ) {
      errors.push(`${pyStr(ruleId)}：severity 必须是非空字符串`);
    }
    if (
      hasOwn(rule, 'applies_when') &&
      typeof rule['applies_when'] !== 'string' &&
      !Array.isArray(rule['applies_when'])
    ) {
      errors.push(`${pyStr(ruleId)}：applies_when 必须是字符串或列表`);
    }
  }
  return errors;
}

function ruleMatchesFacts(rule: Obj, facts: Set<string> | null): boolean {
  if (facts === null) return true;
  const schemaVersions = rule['schema_versions'];
  if (truthy(schemaVersions)) {
    const schemaFacts = new Set(
      [...facts].filter((fact) => fact.startsWith('schema_version_')),
    );
    if (schemaFacts.size > 0) {
      const allowed = new Set<string>();
      for (const version of schemaVersions as any[]) {
        allowed.add(`schema_version_${pyStr(version)}`);
        allowed.add(`schema_version_${pyStr(version).split('.')[0]}`);
      }
      if (![...schemaFacts].some((fact) => allowed.has(fact))) {
        return false;
      }
    }
  }
  const riskTiers = rule['risk_tiers'];
  if (truthy(riskTiers)) {
    const tierFacts = new Set(
      [...facts].filter((fact) => fact.startsWith('risk_tier_')),
    );
    if (tierFacts.size > 0) {
      const allowed = new Set(
        (riskTiers as any[]).map((tier) => `risk_tier_${pyStr(tier).toUpperCase()}`),
      );
      if (![...tierFacts].some((fact) => allowed.has(fact))) {
        return false;
      }
    }
  }
  const appliesWhen = rule['applies_when'];
  if (truthy(appliesWhen)) {
    const required =
      typeof appliesWhen === 'string' ? [appliesWhen] : [...appliesWhen];
    if (!required.every((item) => typeof item === 'string' && facts.has(item))) {
      return false;
    }
  }
  return true;
}

export function selectRules(
  rules: any[],
  scopes: string[],
  facts: Set<string> | null = null,
): Obj[] {
  const selected: Obj[] = [];
  const scopeSet = new Set(scopes);
  for (const rule of rules) {
    if (!isDict(rule)) continue;
    if (hasOwn(rule, 'enabled') && rule['enabled'] === false) continue;
    const scope = rule['scope'];
    if (typeof scope !== 'string' || !scopeSet.has(scope)) continue;
    const rawConditions = getOr(rule, 'condition', []);
    let conditionItems: any[] = [];
    if (Array.isArray(rawConditions)) conditionItems = rawConditions;
    else if (typeof rawConditions === 'string') conditionItems = [...rawConditions];
    if (
      facts !== null &&
      !conditionItems.every(
        (item) => typeof item === 'string' && facts.has(item),
      )
    ) {
      continue;
    }
    if (!ruleMatchesFacts(rule, facts)) continue;
    selected.push(rule);
  }
  selected.sort((left, right) => {
    const leftPriority = Number(getOr(left, 'priority', 0)) || 0;
    const rightPriority = Number(getOr(right, 'priority', 0)) || 0;
    if (leftPriority !== rightPriority) return rightPriority - leftPriority;
    const leftId = pyStr(left['id']);
    const rightId = pyStr(right['id']);
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
  });
  return selected;
}

export function loadRuleScopes(root: string): Record<string, Obj[]> {
  let base = root;
  if (isDir(join(base, 'rules'))) {
    base = join(base, 'rules');
  }
  const scopes: Record<string, Obj[]> = {};
  for (const scope of SCOPES) {
    if (existsSync(join(base, scope))) {
      scopes[scope] = loadRules(join(base, scope));
    }
  }
  return scopes;
}

function loadRuleFile(path: string): [Obj | null, string | null] {
  let data: unknown;
  try {
    data = parseYaml(readFileSync(path, 'utf8'));
  } catch (exc) {
    return [null, `${path}：规则无法解析（${String(exc)}）`];
  }
  if (!isDict(data) || !truthy(data['id'])) {
    return [null, `${path}：规则必须是包含非空 id 的映射`];
  }
  return [data, null];
}

export function loadRuleLayers(root: string): [Obj[], string[]] {
  let base = root;
  if (isDir(join(base, 'rules'))) {
    base = join(base, 'rules');
  }
  const hasScopeDir =
    isDir(base) && SCOPES.some((scope) => isDir(join(base, scope)));
  if (!hasScopeDir) {
    let paths: string[];
    if (isFile(base)) {
      paths = [base];
    } else if (isDir(base)) {
      paths = walkFiles(base, ['.yaml']);
    } else {
      return [[], []];
    }
    const rules: Obj[] = [];
    const errors: string[] = [];
    for (const path of paths) {
      const [data, error] = loadRuleFile(path);
      if (error !== null) {
        errors.push(error);
      } else if (data !== null) {
        rules.push(data);
      }
    }
    return [rules, errors];
  }

  const rules: Obj[] = [];
  const errors: string[] = [];
  for (const scope of SCOPES) {
    const scopeDir = join(base, scope);
    if (!isDir(scopeDir)) continue;
    for (const path of walkFiles(scopeDir, ['.yaml'])) {
      const [data, error] = loadRuleFile(path);
      if (error !== null) {
        errors.push(error);
        continue;
      }
      const rule = data as Obj;
      rules.push(rule);
      const declared = pyStr(getOr(rule, 'scope', null));
      if (declared !== scope) {
        errors.push(
          `${pyStr(rule['id'])}：scope ${pyRepr(declared)} 与目录 ${scope} 不匹配`,
        );
      }
    }
  }
  return [rules, errors];
}

export function loadRuleLayersMulti(roots: string[]): [Obj[], string[]] {
  const rules: Obj[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const root of roots) {
    const resolved = resolve(root);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const [loaded, layerErrors] = loadRuleLayers(resolved);
    rules.push(...loaded);
    errors.push(...layerErrors);
  }
  return [rules, errors];
}

export function resolveRuleConflicts(rules: any[]): [Obj[], string[]] {
  const copies: Obj[] = rules
    .filter(isDict)
    .map((rule) => ({ ...(rule as Obj) }));
  const byId = new Map<string, Obj[]>();
  for (const rule of copies) {
    const ruleId = rule['id'];
    if (truthy(ruleId)) {
      const key = pyStr(ruleId);
      const group = byId.get(key);
      if (group) group.push(rule);
      else byId.set(key, [rule]);
    }
  }

  const conflicts: string[] = [];
  for (const [ruleId, items] of byId) {
    if (items.length < 2) continue;
    const ordered = [...items].sort((left, right) => {
      const leftRank = SCOPE_RANK[pyStr(left['scope'])] ?? -1;
      const rightRank = SCOPE_RANK[pyStr(right['scope'])] ?? -1;
      return leftRank - rightRank;
    });
    const highest = ordered[ordered.length - 1];
    for (const lower of ordered.slice(0, -1)) {
      if (lower['type'] === 'mandatory') {
        conflicts.push(
          `${ruleId}：位于 ${pyStr(lower['scope'])} 的强制规则不能被 ` +
            `${pyStr(highest['scope'])} 替换`,
        );
      } else {
        lower['_overridden_by'] = highest['id'];
      }
    }
  }

  for (const rule of copies) {
    const rawOverrides = getOr(rule, 'overrides', []);
    let overrides: any[] = [];
    if (Array.isArray(rawOverrides)) overrides = rawOverrides;
    else if (typeof rawOverrides === 'string') overrides = [...rawOverrides];
    for (const targetId of overrides) {
      const targets = byId.get(pyStr(targetId)) ?? [];
      if (targets.length === 0) {
        conflicts.push(
          `${pyStr(rule['id'])}：不能覆盖未知规则 ${pyStr(targetId)}`,
        );
        continue;
      }
      for (const target of targets) {
        const targetRank = SCOPE_RANK[pyStr(target['scope'])] ?? 0;
        const ruleRank = SCOPE_RANK[pyStr(rule['scope'])] ?? 0;
        if (targetRank >= ruleRank) {
          conflicts.push(
            `${pyStr(rule['id'])}：不能在相同或更高作用域覆盖 ` +
              `${pyStr(targetId)}`,
          );
        } else if (target['type'] === 'mandatory') {
          conflicts.push(
            `${pyStr(rule['id'])}：不能覆盖强制规则 ${pyStr(targetId)}`,
          );
        } else {
          target['_overridden_by'] = rule['id'];
        }
      }
    }
  }

  const effective = copies.filter((rule) => !truthy(rule['_overridden_by']));
  return [effective, conflicts];
}

export function selectRulesLayered(
  rules: any[],
  scopes: string[],
  facts: Set<string> | null = null,
): [Obj[], string[]] {
  const [effective, conflicts] = resolveRuleConflicts(rules);
  return [selectRules(effective, scopes, facts), conflicts];
}

function rows(artifacts: Obj, artifactType: string, field: string): Obj[] {
  const artifact = artifacts[artifactType];
  if (!isDict(artifact)) return [];
  const list = getOr(artifact, field, []);
  if (!Array.isArray(list)) return [];
  return list.filter(isDict);
}

/* ------------------------------------------------------------------ */
/* 覆盖义务台账与校验器                                                 */
/* ------------------------------------------------------------------ */

const _V2_CASE_MARKERS = [
  'coverage_obligation_ids',
  'coverage_evidence',
  'quality_self_check',
  'objective',
  'postconditions',
  'pass_fail_criteria',
];

function testCaseIrIsLegacy(testCaseIr: unknown): boolean {
  if (!isDict(testCaseIr)) return false;
  const version = testCaseIr['schema_version'];
  if (version !== null && version !== undefined) {
    return pyStr(version) !== '2.0';
  }
  const cases = testCaseIr['test_cases'];
  if (!Array.isArray(cases) || cases.length === 0) return true;
  for (const testCase of cases) {
    if (!isDict(testCase)) continue;
    if (_V2_CASE_MARKERS.some((marker) => hasOwn(testCase, marker))) {
      return false;
    }
  }
  return true;
}

function coverageLedger(artifacts: unknown): Obj | null {
  if (!isDict(artifacts)) return null;
  const ledger = artifacts['coverage_obligation_ir'];
  if (!isDict(ledger)) return null;
  const profile = coverageProfile(artifacts);
  if (profile === 'legacy') return null;
  if (profile === 'obligation-v1') return ledger;
  if (testCaseIrIsLegacy(artifacts['test_case_ir'])) return null;
  return ledger;
}

function obligationId(obligation: Obj): string {
  return pyStr(
    firstTruthy(
      obligation['obligation_id'],
      obligation['id'],
      '<unknown>',
    ),
  );
}

function obligationsOf(artifacts: Obj): Obj[] {
  return rows(artifacts, 'coverage_obligation_ir', 'obligations');
}

function dispositionsOf(artifacts: Obj): Obj[] {
  return rows(artifacts, 'coverage_disposition_ir', 'dispositions');
}

function waiversOf(artifacts: Obj): Obj[] {
  const rowsOut: Obj[] = [];
  for (const key of ['coverage_waiver', 'coverage_waiver_ir', 'waiver', 'waivers']) {
    const value = artifacts[key];
    if (isDict(value)) {
      const nested = value['waivers'];
      if (Array.isArray(nested)) {
        rowsOut.push(...nested.filter(isDict));
      } else if (truthy(value['obligation_id'])) {
        rowsOut.push(value);
      }
    } else if (Array.isArray(value)) {
      rowsOut.push(...value.filter(isDict));
    }
  }
  return rowsOut;
}

function reviewObligationsOf(artifacts: Obj): Obj[] {
  const rowsOut: Obj[] = [];
  for (const key of ['review_obligations', 'review_obligation_ir']) {
    rowsOut.push(...rows(artifacts, key, 'obligations'));
  }
  return rowsOut;
}

function expectedValueErrors(rule: Obj, obligations: Obj[]): string[] {
  const errors: string[] = [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  for (const obligation of obligations) {
    const rawExpected = obligation['expected_values'];
    const expected = isDict(rawExpected) ? rawExpected : {};
    for (const spec of pyIter(obligation['required_evidence'])) {
      if (!isDict(spec)) continue;
      if (spec['match'] !== 'equals' && spec['match'] !== 'enum') continue;
      const field = spec['field'];
      if (
        truthy(field) &&
        !(typeof field === 'string' && hasOwn(expected, field))
      ) {
        errors.push(
          `${obligationId(obligation)}：required_evidence 字段 ` +
            `${pyRepr(field)} 缺少可推导期望值（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
  }
  return errors;
}

function evidenceMatches(spec: Obj, evidence: Obj, expected: Obj): boolean {
  const field = spec['field'];
  if (typeof field !== 'string' || field.length === 0 || !hasOwn(evidence, field)) {
    return false;
  }
  const value = evidence[field];
  const match = truthy(spec['match']) ? spec['match'] : 'present';
  if (match === 'equals') {
    return hasOwn(expected, field) && pyEqual(value, expected[field]);
  }
  if (match === 'enum') {
    const allowed = expected[field];
    if (Array.isArray(allowed)) {
      return allowed.some((item) => pyEqual(value, item));
    }
    return hasOwn(expected, field) && pyEqual(value, allowed);
  }
  if (match === 'regex') {
    const pattern = expected[field];
    if (typeof pattern !== 'string') return false;
    try {
      return new RegExp(`^(?:${pattern})$`).test(pyStr(value));
    } catch {
      return false;
    }
  }
  if (match === 'present' || match === 'non_empty') {
    return nonEmpty(value);
  }
  // 未知匹配方式 fail closed。
  return false;
}

function caseEvidenceFor(artifacts: Obj, obligationIdValue: string): Obj[] {
  const evidenceRows: Obj[] = [];
  for (const testCase of rows(artifacts, 'test_case_ir', 'test_cases')) {
    const evidence = testCase['coverage_evidence'];
    if (!Array.isArray(evidence)) continue;
    for (const entry of evidence) {
      if (!isDict(entry)) continue;
      if (pyStr(entry['obligation_id']) === obligationIdValue) {
        evidenceRows.push(entry);
      }
    }
  }
  return evidenceRows;
}

function validateRequirementSourceRefs(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  return rows(artifacts, 'requirement_ir', 'requirements')
    .filter((requirement) => !truthy(requirement['source_refs']))
    .map(
      (requirement) =>
        `${pyStr(getOr(requirement, 'id', '<unknown>'))}：缺少 source_refs` +
        `（规则 ${pyStr(ruleId)}）`,
    );
}

function validateBusinessRuleSourceRefs(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  return rows(artifacts, 'business_rule_ir', 'rules')
    .filter((businessRule) => !truthy(businessRule['source_refs']))
    .map(
      (businessRule) =>
        `${pyStr(getOr(businessRule, 'id', '<unknown>'))}：缺少 source_refs` +
        `（规则 ${pyStr(ruleId)}）`,
    );
}

function validateCaseExpectedResults(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  return rows(artifacts, 'test_case_ir', 'test_cases')
    .filter((testCase) => !truthy(testCase['expected_results']))
    .map(
      (testCase) =>
        `${pyStr(getOr(testCase, 'case_id', '<unknown>'))}：缺少 expected_results` +
        `（规则 ${pyStr(ruleId)}）`,
    );
}

function validateBoundaryPointExists(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const boundaryRequirements = new Set<any>();
  for (const point of rows(artifacts, 'test_point_ir', 'test_points')) {
    if (point['category'] !== 'boundary') continue;
    for (const requirementId of pyIter(point['requirement_ids'])) {
      boundaryRequirements.add(requirementId);
    }
  }
  const errors: string[] = [];
  for (const requirement of rows(artifacts, 'requirement_ir', 'requirements')) {
    const requirementId = requirement['id'];
    if (
      truthy(requirement['boundaries']) &&
      !boundaryRequirements.has(requirementId)
    ) {
      errors.push(
        `${pyStr(requirementId)}：边界条件没有边界测试点` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validateForbiddenTerms(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const rawTerms = getOr(rule, 'terms', []);
  let termItems: any[] = [];
  if (truthy(rawTerms)) {
    if (Array.isArray(rawTerms)) termItems = rawTerms;
    else if (typeof rawTerms === 'string') termItems = [...rawTerms];
  }
  const terms = termItems.map((term) => pyStr(term));
  const artifactTypes = rule['artifact_types'];
  let selected: Obj = artifacts;
  if (truthy(artifactTypes)) {
    selected = {};
    for (const [artifactType, data] of Object.entries(artifacts)) {
      if (Array.isArray(artifactTypes) && artifactTypes.includes(artifactType)) {
        selected[artifactType] = data;
      }
    }
  }
  const haystack = pyJsonDumps(selected).toLowerCase();
  return terms
    .filter((term) => truthy(term) && haystack.includes(term.toLowerCase()))
    .map(
      (term) =>
        `禁用词 ${pyRepr(term)} 出现（规则 ${pyStr(ruleId)}）`,
    );
}

// -- QA-COV-101..116 --------------------------------------------------------

function validateObligationAllDispositioned(rule: Obj, artifacts: Obj): string[] {
  if (coverageLedger(artifacts) === null) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const obligation of obligationsOf(artifacts)) {
    const status = obligation['status'];
    if (typeof status !== 'string' || !_DISPOSITIONED_STATUSES.has(status)) {
      errors.push(
        `${obligationId(obligation)}：义务未处置` +
          `（status=${pyRepr(status)}，规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validateCoveredObligationHasEvidence(
  rule: Obj,
  artifacts: Obj,
): string[] {
  if (coverageLedger(artifacts) === null) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const obligation of obligationsOf(artifacts)) {
    if (obligation['status'] !== 'covered') continue;
    const id = obligationId(obligation);
    const required = pyIter(obligation['required_evidence']).filter(isDict);
    const rawExpected = obligation['expected_values'];
    const expected = isDict(rawExpected) ? rawExpected : {};
    const entries = caseEvidenceFor(artifacts, id);
    if (entries.length === 0) {
      errors.push(
        `${id}：covered 义务缺少用例级覆盖证据` +
          `（规则 ${pyStr(ruleId)}）`,
      );
      continue;
    }
    if (
      !entries.some((entry) =>
        required.every((spec) => evidenceMatches(spec, entry, expected)),
      )
    ) {
      errors.push(
        `${id}：covered 义务证据不匹配 required_evidence` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validateRiskObligationStatusComplete(
  rule: Obj,
  artifacts: Obj,
): string[] {
  if (coverageLedger(artifacts) === null) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const obligation of obligationsOf(artifacts)) {
    const risk = pyStr(firstTruthy(obligation['risk_level'], '')).toUpperCase();
    if (!_HIGH_RISK.has(risk)) continue;
    const status = obligation['status'];
    if (typeof status !== 'string' || !_TERMINAL_STATUSES.has(status)) {
      errors.push(
        `${obligationId(obligation)}：${risk} 风险义务未闭环` +
          `（status=${pyRepr(status)}，规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function familyCompleteness(
  rule: Obj,
  artifacts: Obj,
  family: string,
): [Obj[], string[]] {
  if (coverageLedger(artifacts) === null) return [[], []];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const obligations = obligationsOf(artifacts).filter(
    (obligation) => obligation['family'] === family,
  );
  const errors: string[] = [];
  for (const obligation of obligations) {
    const status = obligation['status'];
    const risk = pyStr(firstTruthy(obligation['risk_level'], '')).toUpperCase();
    if (typeof status === 'string' && _TERMINAL_STATUSES.has(status)) continue;
    if (
      status === 'pending' &&
      (risk === 'LOW' || risk === 'MEDIUM')
    ) {
      continue;
    }
    errors.push(
      `${obligationId(obligation)}：${family} 义务未完成处置` +
        `（status=${pyRepr(status)}，规则 ${pyStr(ruleId)}）`,
    );
  }
  return [obligations, errors];
}

function groupByTarget(obligations: Obj[]): Map<string, Obj[]> {
  const groups = new Map<string, Obj[]>();
  for (const obligation of obligations) {
    const rawTarget = obligation['target'];
    const target = isDict(rawTarget) ? rawTarget : {};
    const key = pyStr(
      firstTruthy(
        target['operation_id'],
        target['id'],
        target['entity'],
        '<unknown>',
      ),
    );
    const group = groups.get(key);
    if (group) group.push(obligation);
    else groups.set(key, [obligation]);
  }
  return groups;
}

function dimsOf(items: Obj[], key: string): Set<string> {
  return new Set(items.map((item) => pyStr(firstTruthy(item[key], ''))));
}

function validateBoundaryCoverageComplete(rule: Obj, artifacts: Obj): string[] {
  const [obligations, errors] = familyCompleteness(rule, artifacts, 'boundary');
  errors.push(...expectedValueErrors(rule, obligations));
  return errors;
}

function validateDecisionRuleCoverageComplete(
  rule: Obj,
  artifacts: Obj,
): string[] {
  const [obligations, errors] = familyCompleteness(rule, artifacts, 'decision');
  errors.push(...expectedValueErrors(rule, obligations));
  return errors;
}

function validateStateTransitionCoverageComplete(
  rule: Obj,
  artifacts: Obj,
): string[] {
  const [obligations, errors] = familyCompleteness(rule, artifacts, 'state');
  errors.push(...expectedValueErrors(rule, obligations));
  const ruleId = getOr(rule, 'id', '<unknown>');
  for (const [targetId, group] of groupByTarget(obligations)) {
    const items = dimsOf(group, 'coverage_item');
    const dimensions = dimsOf(group, 'dimension_id');
    const hasValid =
      items.has('transition_valid') || dimensions.has('TRANS-VALID');
    const hasInvalid =
      items.has('transition_invalid') || dimensions.has('TRANS-INVALID');
    if (hasValid && !hasInvalid) {
      errors.push(
        `${targetId}：状态迁移缺少非法迁移覆盖（transition_invalid）` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validatePermissionMatrixCoverageComplete(
  rule: Obj,
  artifacts: Obj,
): string[] {
  const [obligations, errors] = familyCompleteness(rule, artifacts, 'permission');
  errors.push(...expectedValueErrors(rule, obligations));
  const ruleId = getOr(rule, 'id', '<unknown>');
  for (const [targetId, group] of groupByTarget(obligations)) {
    const items = dimsOf(group, 'coverage_item');
    if (items.has('allow') && !items.has('deny')) {
      errors.push(
        `${targetId}：权限矩阵缺少拒绝（deny）覆盖项` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validateDataLifecycleCoverageComplete(
  rule: Obj,
  artifacts: Obj,
): string[] {
  const [obligations, errors] = familyCompleteness(rule, artifacts, 'data');
  errors.push(...expectedValueErrors(rule, obligations));
  const ruleId = getOr(rule, 'id', '<unknown>');
  const lifecycle = new Set(['create', 'read', 'update', 'delete']);
  for (const [targetId, group] of groupByTarget(obligations)) {
    const items = new Set(
      [...dimsOf(group, 'coverage_item')].filter((item) => lifecycle.has(item)),
    );
    if (items.size > 0 && items.size !== lifecycle.size) {
      const missing = [...lifecycle]
        .filter((item) => !items.has(item))
        .sort();
      errors.push(
        `${targetId}：数据生命周期不完整，缺少 ${pyRepr(missing)}` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validateInterfaceOperationCoverageComplete(
  rule: Obj,
  artifacts: Obj,
): string[] {
  const [obligations, errors] = familyCompleteness(rule, artifacts, 'interface');
  errors.push(...expectedValueErrors(rule, obligations));
  const ruleId = getOr(rule, 'id', '<unknown>');
  for (const [operationId, group] of groupByTarget(obligations)) {
    const items = dimsOf(group, 'coverage_item');
    if (!items.has('operation')) {
      errors.push(
        `${operationId}：接口缺少 operation 覆盖项` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validateExceptionCoverageComplete(rule: Obj, artifacts: Obj): string[] {
  const [obligations, errors] = familyCompleteness(rule, artifacts, 'exception');
  errors.push(...expectedValueErrors(rule, obligations));
  const ruleId = getOr(rule, 'id', '<unknown>');
  for (const obligation of obligations) {
    if (
      obligation['status'] === 'pending' &&
      !truthy(obligation['question'])
    ) {
      errors.push(
        `${obligationId(obligation)}：pending 异常义务缺少问题说明` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validateCombinatorialStrengthMet(rule: Obj, artifacts: Obj): string[] {
  const ledger = coverageLedger(artifacts);
  if (ledger === null) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const obligations = obligationsOf(artifacts);
  const tupleObligations = obligations.filter((obligation) => {
    const dimensionId = pyStr(firstTruthy(obligation['dimension_id'], ''));
    const coverageItem = pyStr(firstTruthy(obligation['coverage_item'], ''));
    return dimensionId === 'PARAM' || coverageItem.startsWith('tuple:');
  });
  const missingModel = obligations.filter(
    (obligation) => obligation['coverage_item'] === 'PARAM-MODEL-MISSING',
  );
  const errors: string[] = [];

  const rawThreshold = getOr(rule, 'min_tuple_coverage', undefined);
  let threshold: number;
  let thresholdIsFloat: boolean;
  if (typeof rawThreshold === 'number' && Number.isInteger(rawThreshold)) {
    threshold = rawThreshold;
    thresholdIsFloat = false;
  } else if (typeof rawThreshold === 'number') {
    threshold = rawThreshold;
    thresholdIsFloat = true;
  } else {
    // Python 的默认值是 1.0（float），消息里保留 "1.0"。
    threshold = 1.0;
    thresholdIsFloat = true;
  }
  if (tupleObligations.length > 0) {
    const covered = tupleObligations.filter(
      (obligation) => obligation['status'] === 'covered',
    ).length;
    const ratio = covered / tupleObligations.length;
    if (ratio + 1e-9 < threshold) {
      const thresholdText = thresholdIsFloat
        ? pyFloatRepr(threshold)
        : String(threshold);
      errors.push(
        `tuple_coverage ${ratio.toFixed(3)}（${covered}/` +
          `${tupleObligations.length}）低于要求 ${thresholdText}` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }

  for (const obligation of missingModel) {
    const status = obligation['status'];
    if (status !== 'covered' && status !== 'waived') {
      errors.push(
        `${obligationId(obligation)}：缺少 parameter_model，` +
          `组合覆盖义务未闭环（status=` +
          `${pyRepr(status)}，规则 ${pyStr(ruleId)}）`,
      );
    }
  }

  const models = rows(artifacts, 'test_model_ir', 'models');
  const allowLower = truthy(rule['allow_lower_strength']);
  for (const model of models) {
    if (model['type'] !== 'parameter_model') continue;
    const parameters = model['parameters'];
    const factorCount = Array.isArray(parameters) ? parameters.length : 0;
    const declared = model['strength'];
    if (
      factorCount >= 3 &&
      typeof declared === 'number' &&
      Number.isInteger(declared) &&
      declared < 2 &&
      !allowLower
    ) {
      errors.push(
        `${pyStr(getOr(model, 'id', '<unknown>'))}：${factorCount} 个参数因子的` +
          `声明组合强度 ${pyStr(declared)} 低于 pairwise（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validateNoDuplicateObligationDisposition(
  rule: Obj,
  artifacts: Obj,
): string[] {
  if (coverageLedger(artifacts) === null) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const obligation of obligationsOf(artifacts)) {
    const id = obligationId(obligation);
    if (seen.has(id)) {
      errors.push(`${id}：台账中义务重复（规则 ${pyStr(ruleId)}）`);
    }
    seen.add(id);
  }

  const groups: Array<[string, Obj[]]> = [
    ['处置提议', dispositionsOf(artifacts)],
    ['豁免', waiversOf(artifacts)],
  ];
  for (const [label, list] of groups) {
    const counted = new Set<string>();
    for (const row of list) {
      const id = pyStr(firstTruthy(row['obligation_id'], ''));
      if (!id) continue;
      if (counted.has(id)) {
        errors.push(`${id}：${label}重复（规则 ${pyStr(ruleId)}）`);
      }
      counted.add(id);
    }
  }
  return errors;
}

function validatePendingBlocksHighRisk(rule: Obj, artifacts: Obj): string[] {
  if (coverageLedger(artifacts) === null) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const obligation of obligationsOf(artifacts)) {
    const risk = pyStr(firstTruthy(obligation['risk_level'], '')).toUpperCase();
    if (!_HIGH_RISK.has(risk)) continue;
    const status = obligation['status'];
    if (status === 'pending' || status === 'not_applicable_proposed') {
      errors.push(
        `${obligationId(obligation)}：${risk} 风险义务不得停留在` +
          ` ${pyStr(status)}（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function waiverApproved(waiver: Obj): boolean {
  const approvedBy = waiver['approved_by'];
  return (
    Array.isArray(approvedBy) &&
    approvedBy.length > 0 &&
    approvedBy.every((item) => typeof item === 'string' && item.length > 0) &&
    truthy(waiver['residual_risk_owner']) &&
    truthy(waiver['expires_at'])
  );
}

function validateWaiverApprovedForNa(rule: Obj, artifacts: Obj): string[] {
  if (coverageLedger(artifacts) === null) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  const waivers = new Map<string, Obj>();
  for (const row of waiversOf(artifacts)) {
    if (truthy(row['obligation_id'])) {
      waivers.set(pyStr(row['obligation_id']), row);
    }
  }
  const dispositions = new Map<string, Obj>();
  for (const row of dispositionsOf(artifacts)) {
    if (truthy(row['obligation_id'])) {
      dispositions.set(pyStr(row['obligation_id']), row);
    }
  }
  for (const obligation of obligationsOf(artifacts)) {
    const id = obligationId(obligation);
    const status = obligation['status'];
    const risk = pyStr(firstTruthy(obligation['risk_level'], '')).toUpperCase();
    if (status === 'not_applicable_proposed') {
      errors.push(`${id}：N/A 尚未批准（规则 ${pyStr(ruleId)}）`);
    } else if (status === 'not_applicable') {
      if (_HIGH_RISK.has(risk)) {
        const waiver = waivers.get(id);
        if (waiver === undefined || !waiverApproved(waiver)) {
          errors.push(
            `${id}：${risk} N/A 缺少已批准的人工豁免` +
              `（规则 ${pyStr(ruleId)}）`,
          );
        }
      } else {
        const disposition = dispositions.get(id);
        if (
          disposition === undefined ||
          disposition['requested_disposition'] !== 'not_applicable' ||
          !truthy(disposition['rationale'])
        ) {
          errors.push(
            `${id}：N/A 缺少评审员确认的处置理由` +
              `（规则 ${pyStr(ruleId)}）`,
          );
        }
      }
    } else if (status === 'waived') {
      const waiver = waivers.get(id);
      if (waiver === undefined || !waiverApproved(waiver)) {
        errors.push(
          `${id}：waived 义务缺少已批准的豁免` +
            `（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
  }
  return errors;
}

function validateReviewerObligationsAddressed(
  rule: Obj,
  artifacts: Obj,
): string[] {
  if (coverageLedger(artifacts) === null) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const byId = new Map<string, Obj>();
  for (const obligation of obligationsOf(artifacts)) {
    byId.set(obligationId(obligation), obligation);
  }
  const errors: string[] = [];
  for (const review of reviewObligationsOf(artifacts)) {
    const id = pyStr(firstTruthy(review['obligation_id'], '<unknown>'));
    const obligation = byId.get(id);
    if (obligation === undefined) {
      errors.push(
        `${id}：评审员义务未合并入台账` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    } else if (
      typeof obligation['status'] !== 'string' ||
      !_TERMINAL_STATUSES.has(obligation['status'])
    ) {
      errors.push(
        `${id}：评审员义务未处置` +
          `（status=${pyRepr(obligation['status'])}，规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  for (const obligation of obligationsOf(artifacts)) {
    if (obligation['family'] !== 'reviewer') continue;
    if (
      typeof obligation['status'] !== 'string' ||
      !_TERMINAL_STATUSES.has(obligation['status'])
    ) {
      errors.push(
        `${obligationId(obligation)}：评审员义务未处置` +
          `（status=${pyRepr(obligation['status'])}，规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validateCoverageTargetsDeclared(rule: Obj, artifacts: Obj): string[] {
  if (coverageLedger(artifacts) === null) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const strategy = artifacts['strategy_ir'];
  if (!isDict(strategy)) {
    return [`缺少 strategy_ir，无法校验 coverage_targets（规则 ${pyStr(ruleId)}）`];
  }

  const tiersByFamily = new Map<string, Set<string>>();
  for (const obligation of obligationsOf(artifacts)) {
    const family = pyStr(firstTruthy(obligation['family'], ''));
    if (!family) continue;
    const risk = pyStr(firstTruthy(obligation['risk_level'], '')).toUpperCase();
    let tiers = tiersByFamily.get(family);
    if (!tiers) {
      tiers = new Set<string>();
      tiersByFamily.set(family, tiers);
    }
    if (risk) tiers.add(risk);
  }

  const rawTargets = strategy['coverage_targets'];
  const targets = isDict(rawTargets) ? rawTargets : {};
  const rawNested = targets['families'];
  const nested = isDict(rawNested) ? rawNested : {};
  if (Object.keys(targets).length === 0 && tiersByFamily.size === 0) {
    return [`strategy_ir.coverage_targets 未声明（规则 ${pyStr(ruleId)}）`];
  }

  const errors: string[] = [];
  for (const family of [...tiersByFamily.keys()].sort()) {
    const tiers = tiersByFamily.get(family) as Set<string>;
    const declaration = hasOwn(targets, family)
      ? targets[family]
      : nested[family];
    if (declaration === undefined || declaration === null) {
      errors.push(
        `${family}：coverage_targets 未声明 family 目标` +
          `（规则 ${pyStr(ruleId)}）`,
      );
      continue;
    }
    if (isDict(declaration) && tiers.size > 0) {
      const declared = new Set(
        Object.keys(declaration).map((key) => key.toUpperCase()),
      );
      const missing = [...tiers].filter((tier) => !declared.has(tier));
      if (
        missing.length > 0 &&
        !['ALL', 'DEFAULT', '*'].some((key) => declared.has(key))
      ) {
        errors.push(
          `${family}：coverage_targets 缺少风险层 ` +
            `${pyRepr(missing.sort())}（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
  }

  const rawGlobalTiers = truthy(targets['risk_tiers'])
    ? targets['risk_tiers']
    : targets['tiers'];
  const declaredGlobally = isDict(rawGlobalTiers)
    ? new Set(Object.keys(rawGlobalTiers).map((key) => key.toUpperCase()))
    : new Set<string>();
  for (const family of [...tiersByFamily.keys()].sort()) {
    const tiers = tiersByFamily.get(family) as Set<string>;
    const declaration = hasOwn(targets, family)
      ? targets[family]
      : nested[family];
    const declaredHere = isDict(declaration)
      ? new Set(Object.keys(declaration).map((key) => key.toUpperCase()))
      : new Set<string>();
    for (const tier of [...tiers].sort()) {
      if (declaredGlobally.has(tier) || declaredHere.has(tier)) continue;
      errors.push(
        `${family}：coverage_targets 缺少 ${tier} 风险层目标` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

/* ------------------------------------------------------------------ */
/* 用例质量、可追溯性与治理校验器                                       */
/* ------------------------------------------------------------------ */

const _VAGUE_TERMS = [
  '适当', '合适', '正常', '若干', '合理', '有效数据', '一些', '等等',
  '视情况', '按需', 'appropriate', 'suitable', 'valid data', 'some',
  'etc.', 'as needed',
];
const _PRECONDITION_VAGUE_TERMS = [
  ..._VAGUE_TERMS,
  '已准备好',
  '准备好',
  '就绪',
];
const _VAGUE_EXPECTED_RESULTS = new Set([
  '正常', '正常工作', '系统正常工作', '工作正常', '成功', '执行成功',
  'ok', 'works', 'success',
]);
const _CONCRETE_TOKEN =
  /\d|["'“”「」『』`][^"'“”「」『』`]+["'“”「」『』`]|\b[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)+\b|[<>=!]=?/;
const _NINE_CRITERIA = [
  'correctness', 'feasibility', 'necessity', 'understandability',
  'traceability', 'consistency', 'precision', 'completeness',
  'conciseness',
];
const _WAIVER_REQUIRED_FIELDS = [
  'waiver_id', 'obligation_id', 'risk_level', 'reason_code', 'rationale',
  'residual_risk', 'residual_risk_owner', 'compensating_verification',
  'remediation_plan', 'approved_by', 'approved_at', 'expires_at',
  'ledger_digest', 'signature',
];
const _COMPENSATING_VERIFICATION_TYPES = new Set([
  'contract_test', 'monitoring_alert', 'manual_verification',
  'staged_rollout', 'rollback_plan',
]);
const _DESIGNER_FIELDS = ['designed_by', 'designer', 'author', 'created_by'];

function caseRows(artifacts: Obj): Obj[] {
  return rows(artifacts, 'test_case_ir', 'test_cases');
}

function caseLabel(testCase: Obj): string {
  return pyStr(firstTruthy(testCase['case_id'], '<unknown>'));
}

const RECOGNIZED_COVERAGE_PROFILES = new Set(['legacy', 'obligation-v1']);

function coverageProfile(artifacts: Obj): string | null {
  const value = artifacts['coverage_profile'];
  if (typeof value === 'string') return value;
  if (isDict(value)) {
    const profile = truthy(value['coverage_profile'])
      ? value['coverage_profile']
      : value['profile'];
    if (typeof profile === 'string') return profile;
  }
  for (const key of ['run', 'run_manifest', 'run_json', 'run_metadata']) {
    const row = artifacts[key];
    if (isDict(row)) {
      const profile = row['coverage_profile'];
      if (typeof profile === 'string') return profile;
    }
  }
  return null;
}

function qualityLegacy(artifacts: Obj): boolean {
  const profile = coverageProfile(artifacts);
  if (profile === 'legacy') return true;
  if (profile !== null) return false;
  const testCaseIr = artifacts['test_case_ir'];
  if (!isDict(testCaseIr)) return true;
  const version = testCaseIr['schema_version'];
  return version === null || version === undefined || pyStr(version) !== '2.0';
}

function isAscii(value: string): boolean {
  return /^[\x00-\x7F]*$/.test(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function bannedHits(text: any, terms: readonly string[] = _VAGUE_TERMS): string[] {
  const lowered = pyStr(text).toLowerCase();
  const hits: string[] = [];
  for (const term of terms) {
    const needle = term.toLowerCase();
    if (!needle) continue;
    if (isAscii(needle)) {
      const pattern = new RegExp(
        '(?<![a-z])' + escapeRegExp(needle) + '(?![a-z])',
      );
      if (pattern.test(lowered)) hits.push(term);
    } else if (lowered.includes(needle)) {
      hits.push(term);
    }
  }
  return hits;
}

function hasConcreteToken(text: any): boolean {
  return _CONCRETE_TOKEN.test(pyStr(text));
}

function isVagueText(
  text: any,
  terms: readonly string[] = _VAGUE_TERMS,
): boolean {
  return bannedHits(text, terms).length > 0 && !hasConcreteToken(text);
}

function isUnverifiableResult(text: any): boolean {
  const stripped = pyStr(text)
    .replace(/[\s。.!！;；]+$/, '')
    .trim()
    .toLowerCase();
  if (_VAGUE_EXPECTED_RESULTS.has(stripped)) return true;
  return isVagueText(text);
}

function valueIsSpecific(value: any): boolean {
  if (value === null || value === undefined) {
    // 显式 None 是空值/缺失输入用例的具体输入，不是“没填”。
    return true;
  }
  if (typeof value === 'boolean') return true;
  if (typeof value === 'number') return true;
  if (typeof value === 'string') {
    return value.trim().length > 0 && !isVagueText(value);
  }
  if (Array.isArray(value) || isDict(value)) {
    const empty = Array.isArray(value)
      ? value.length === 0
      : Object.keys(value).length === 0;
    if (empty) return false;
    return !isVagueText(pyJsonDumps(value, { default: (item) => pyStr(item) }));
  }
  return false;
}

function rowIsSpecific(row: Obj): boolean {
  return Object.values(row).some((value) => valueIsSpecific(value));
}

function iterStringValues(value: any): string[] {
  if (typeof value === 'string') return [value];
  if (isDict(value)) {
    const collected: string[] = [];
    for (const item of Object.values(value)) {
      collected.push(...iterStringValues(item));
    }
    return collected;
  }
  if (Array.isArray(value)) {
    const collected: string[] = [];
    for (const item of value) {
      collected.push(...iterStringValues(item));
    }
    return collected;
  }
  return [];
}

// -- QA-CASE-101..112 --------------------------------------------------------

function validateIso29119FieldsPresent(rule: Obj, artifacts: Obj): string[] {
  if (qualityLegacy(artifacts)) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const fields = [
    'case_id', 'objective', 'preconditions', 'test_data', 'steps',
    'expected_results', 'postconditions', 'environment',
    'pass_fail_criteria', 'priority', 'requirement_ids', 'source_refs',
  ];
  const errors: string[] = [];
  for (const testCase of caseRows(artifacts)) {
    for (const field of fields) {
      if (!nonEmpty(testCase[field])) {
        errors.push(
          `${caseLabel(testCase)}：ISO 29119-3 字段缺少 ${field}` +
            `（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
  }
  return errors;
}

function validateObjectiveTraceable(rule: Obj, artifacts: Obj): string[] {
  if (qualityLegacy(artifacts)) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const testCase of caseRows(artifacts)) {
    const objective = pyStr(firstTruthy(testCase['objective'], ''));
    const traceable = [
      'requirement_ids', 'rule_ids', 'test_point_ids',
      'coverage_obligation_ids', 'source_refs',
    ].some((field) => expectedList(testCase[field]).length > 0);
    if (!objective) {
      errors.push(
        `${caseLabel(testCase)}：缺少 objective（规则 ${pyStr(ruleId)}）`,
      );
    } else if (!traceable) {
      errors.push(
        `${caseLabel(testCase)}：objective 未关联需求/规则/义务/来源` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validatePrecisionNoVagueTerms(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const testCase of caseRows(artifacts)) {
    const caseId = caseLabel(testCase);
    expectedList(testCase['steps']).forEach((step, index) => {
      const hits = bannedHits(step);
      if (hits.length > 0 && !hasConcreteToken(step)) {
        errors.push(
          `${caseId}：步骤 ${index + 1} 含无依据模糊词 ` +
            `${pyRepr(hits[0])}（规则 ${pyStr(ruleId)}）`,
        );
      }
    });
    expectedList(testCase['expected_results']).forEach((result, index) => {
      const hits = bannedHits(result);
      if (hits.length > 0 && !hasConcreteToken(result)) {
        errors.push(
          `${caseId}：预期结果 ${index + 1} 含无依据模糊词 ` +
            `${pyRepr(hits[0])}（规则 ${pyStr(ruleId)}）`,
        );
      }
    });
    expectedList(testCase['test_data']).forEach((row, index) => {
      if (!isDict(row)) return;
      const hits: string[] = [];
      for (const text of iterStringValues(row)) {
        hits.push(...bannedHits(text));
      }
      // 具体性只看值本身；json.dumps 的结构引号不能算作具体值。
      if (hits.length > 0 && !rowIsSpecific(row)) {
        errors.push(
          `${caseId}：test_data ${index + 1} 含无依据模糊词 ` +
            `${pyRepr(hits[0])}（规则 ${pyStr(ruleId)}）`,
        );
      }
    });
  }
  return errors;
}

function validateExpectedResultsVerifiable(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const testCase of caseRows(artifacts)) {
    const results = expectedList(testCase['expected_results']);
    if (results.length === 0) {
      errors.push(
        `${caseLabel(testCase)}：缺少 expected_results` +
          `（规则 ${pyStr(ruleId)}）`,
      );
      continue;
    }
    results.forEach((result, index) => {
      if (!pyStr(result).trim() || isUnverifiableResult(result)) {
        errors.push(
          `${caseLabel(testCase)}：预期结果 ${index + 1} 不可判定` +
            `（规则 ${pyStr(ruleId)}）`,
        );
      }
    });
  }
  return errors;
}

function validateTestDataSpecific(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const testCase of caseRows(artifacts)) {
    const dataRows = expectedList(testCase['test_data']);
    if (dataRows.length === 0) {
      errors.push(
        `${caseLabel(testCase)}：缺少 test_data（规则 ${pyStr(ruleId)}）`,
      );
      continue;
    }
    const hasSpecific = dataRows.some(
      (row) =>
        isDict(row) && Object.keys(row).length > 0 && rowIsSpecific(row),
    );
    if (!hasSpecific) {
      errors.push(
        `${caseLabel(testCase)}：test_data 缺少具体值` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validatePreconditionsSufficient(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const testCase of caseRows(artifacts)) {
    const preconditions = expectedList(testCase['preconditions']);
    if (preconditions.length === 0) {
      errors.push(
        `${caseLabel(testCase)}：缺少 preconditions` +
          `（规则 ${pyStr(ruleId)}）`,
      );
      continue;
    }
    preconditions.forEach((text, index) => {
      if (
        !pyStr(text).trim() ||
        isVagueText(text, _PRECONDITION_VAGUE_TERMS)
      ) {
        errors.push(
          `${caseLabel(testCase)}：前置条件 ${index + 1} 不充分` +
            `（规则 ${pyStr(ruleId)}）`,
        );
      }
    });
  }
  return errors;
}

function validateEnvironmentPresent(rule: Obj, artifacts: Obj): string[] {
  if (qualityLegacy(artifacts)) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  return caseRows(artifacts)
    .filter((testCase) => expectedList(testCase['environment']).length === 0)
    .map(
      (testCase) =>
        `${caseLabel(testCase)}：缺少 environment（规则 ${pyStr(ruleId)}）`,
    );
}

function validatePostconditionsPresent(rule: Obj, artifacts: Obj): string[] {
  if (qualityLegacy(artifacts)) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  return caseRows(artifacts)
    .filter((testCase) => expectedList(testCase['postconditions']).length === 0)
    .map(
      (testCase) =>
        `${caseLabel(testCase)}：缺少 postconditions（规则 ${pyStr(ruleId)}）`,
    );
}

function validatePassFailCriteriaPresent(rule: Obj, artifacts: Obj): string[] {
  if (qualityLegacy(artifacts)) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const testCase of caseRows(artifacts)) {
    const criteria = expectedList(testCase['pass_fail_criteria']);
    if (criteria.length === 0) {
      errors.push(
        `${caseLabel(testCase)}：缺少 pass_fail_criteria` +
          `（规则 ${pyStr(ruleId)}）`,
      );
      continue;
    }
    if (criteria.some((item) => !pyStr(item).trim())) {
      errors.push(
        `${caseLabel(testCase)}：pass_fail_criteria 含空项` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

export function computeCaseIntentHash(testCase: Obj): string {
  return computeIntentHash(testCase);
}

function validateCaseIntentUnique(rule: Obj, artifacts: Obj): string[] {
  // 意图哈希包含 v2 的 coverage_obligation_ids；legacy 空字段会造成假重复。
  if (qualityLegacy(artifacts)) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  const seen = new Map<string, string>();
  for (const testCase of caseRows(artifacts)) {
    const caseId = caseLabel(testCase);
    const intentHash = computeCaseIntentHash(testCase);
    const declared = testCase['intent_hash'];
    if (typeof declared === 'string' && declared && declared !== intentHash) {
      errors.push(
        `${caseId}：intent_hash 与工具计算不一致` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
    const previous = seen.get(intentHash);
    if (previous !== undefined) {
      errors.push(
        `${caseId}：intent_hash 与 ${previous} 重复` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    } else {
      seen.set(intentHash, caseId);
    }
  }
  return errors;
}

function validateCaseConciseness(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  let threshold = getOr(rule, 'max_steps', 15);
  if (typeof threshold !== 'number' || !Number.isInteger(threshold)) {
    threshold = 15;
  }
  const errors: string[] = [];
  for (const testCase of caseRows(artifacts)) {
    const steps = expectedList(testCase['steps']);
    if (steps.length > threshold) {
      errors.push(
        `${caseLabel(testCase)}：步骤数 ${steps.length} 超过阈值 ` +
          `${threshold}（规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function validateNineCriteriaSelfCheck(rule: Obj, artifacts: Obj): string[] {
  if (qualityLegacy(artifacts)) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const testCase of caseRows(artifacts)) {
    const rawSelfCheck = testCase['quality_self_check'];
    const selfCheck = isDict(rawSelfCheck) ? rawSelfCheck : {};
    for (const criterion of _NINE_CRITERIA) {
      const value = selfCheck[criterion];
      const status = isDict(value) ? value['status'] : value;
      if (status !== 'pass') {
        errors.push(
          `${caseLabel(testCase)}：九项自检缺少或未通过 ` +
            `${criterion}（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
  }
  return errors;
}

// -- QA-TRACE-101..103 -------------------------------------------------------

function ledgerObligations(artifacts: Obj): Map<string, Obj> {
  const result = new Map<string, Obj>();
  for (const obligation of obligationsOf(artifacts)) {
    result.set(obligationId(obligation), obligation);
  }
  return result;
}

function validateObligationTraceability(rule: Obj, artifacts: Obj): string[] {
  if (qualityLegacy(artifacts)) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const ledger = artifacts['coverage_obligation_ir'];
  const ledgerPresent = isDict(ledger);
  const known = ledgerPresent ? ledgerObligations(artifacts) : new Map<string, Obj>();
  const errors: string[] = [];
  const referenced = new Set<string>();
  for (const testCase of caseRows(artifacts)) {
    const caseId = caseLabel(testCase);
    const ids = expectedList(testCase['coverage_obligation_ids']).map(
      (item) => pyStr(item),
    );
    if (ids.length === 0) {
      errors.push(
        `${caseId}：缺少 coverage_obligation_ids` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
    for (const id of ids) {
      referenced.add(id);
      if (ledgerPresent && !known.has(id)) {
        errors.push(
          `${caseId}：引用未知义务 ${id}（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
    for (const entry of expectedList(testCase['coverage_evidence'])) {
      if (!isDict(entry)) continue;
      const evidenceId = pyStr(firstTruthy(entry['obligation_id'], ''));
      if (!evidenceId) {
        errors.push(
          `${caseId}：coverage_evidence 缺少 obligation_id` +
            `（规则 ${pyStr(ruleId)}）`,
        );
      } else if (!ids.includes(evidenceId)) {
        errors.push(
          `${caseId}：coverage_evidence 义务 ${evidenceId} 未在 ` +
            `coverage_obligation_ids 中声明（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
  }
  if (ledgerPresent) {
    for (const [id, obligation] of known) {
      if (obligation['status'] === 'covered' && !referenced.has(id)) {
        errors.push(
          `${id}：covered 义务没有用例追溯（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
  }
  return errors;
}

function validateRiskTraceability(rule: Obj, artifacts: Obj): string[] {
  if (qualityLegacy(artifacts)) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const risks = rows(artifacts, 'risk_ir', 'risks');
  if (risks.length === 0) return [];
  const ledgerPresent = isDict(artifacts['coverage_obligation_ir']);
  const known = ledgerPresent ? ledgerObligations(artifacts) : new Map<string, Obj>();
  const errors: string[] = [];
  for (const risk of risks) {
    const riskId = pyStr(firstTruthy(risk['id'], '<unknown>'));
    const ids = expectedList(risk['obligation_ids']).map((item) => pyStr(item));
    if (ids.length === 0) {
      errors.push(
        `${riskId}：风险未关联覆盖义务（规则 ${pyStr(ruleId)}）`,
      );
      continue;
    }
    const riskLevel = pyStr(firstTruthy(risk['level'], '')).toUpperCase();
    for (const id of ids) {
      if (!ledgerPresent) continue;
      const obligation = known.get(id);
      if (obligation === undefined) {
        errors.push(
          `${riskId}：引用未知义务 ${id}（规则 ${pyStr(ruleId)}）`,
        );
      } else if (
        _HIGH_RISK.has(riskLevel) &&
        (typeof obligation['status'] !== 'string' ||
          !_TERMINAL_STATUSES.has(obligation['status']))
      ) {
        errors.push(
          `${riskId}：${riskLevel} 风险义务 ${id} 未闭环` +
            `（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
  }
  return errors;
}

function validateCoverageEvidenceSourceRefs(
  rule: Obj,
  artifacts: Obj,
): string[] {
  if (qualityLegacy(artifacts)) return [];
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const testCase of caseRows(artifacts)) {
    const caseId = caseLabel(testCase);
    for (const entry of expectedList(testCase['coverage_evidence'])) {
      if (!isDict(entry)) continue;
      const id = pyStr(firstTruthy(entry['obligation_id'], ''));
      const refs = entry['source_refs'];
      const hasRefs =
        (Array.isArray(refs) &&
          refs.some((item) => truthy(item) && pyStr(item).trim().length > 0)) ||
        ['source_ref', 'evidence_ref'].some(
          (key) =>
            typeof entry[key] === 'string' && entry[key].trim().length > 0,
        );
      if (!hasRefs) {
        errors.push(
          `${caseId}：coverage_evidence ${id || '<unknown>'} ` +
            `缺少 source_refs（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
  }
  return errors;
}

// -- QA-GOV-001..009 ---------------------------------------------------------

function resolveRulesRoot(rule: Obj): string {
  const raw = truthy(rule['rules_root']) ? rule['rules_root'] : 'rules';
  const root = String(raw);
  if (!isAbsolute(root) && !existsSync(root)) {
    const candidate = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
      root,
    );
    if (existsSync(candidate)) return candidate;
  }
  return root;
}

function validateMandatoryRuleNotDisabled(rule: Obj, artifacts: Obj): string[] {
  const root = resolveRulesRoot(rule);
  if (!existsSync(root)) return [];
  let paths: string[];
  if (isFile(root)) {
    paths = [root];
  } else {
    paths = [...walkFiles(root, ['.yaml']), ...walkFiles(root, ['.yml'])];
  }
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  for (const path of paths) {
    let data: unknown;
    try {
      data = parseYaml(readFileSync(path, 'utf8'));
    } catch {
      continue;
    }
    if (!isDict(data)) continue;
    if (data['type'] === 'mandatory' && data['enabled'] === false) {
      const label = truthy(data['id']) ? data['id'] : path;
      errors.push(
        `${pyStr(label)}：强制规则被禁用（文件 ${path}，` +
          `规则 ${pyStr(ruleId)}）`,
      );
    }
  }
  return errors;
}

function waiverLabel(item: Obj, index = 0): string {
  return pyStr(firstTruthy(item['waiver_id'], item['obligation_id'], `<waiver-${index}>`));
}

function validateWaiverSignatureValid(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  waiversOf(artifacts).forEach((waiver, index) => {
    const label = waiverLabel(waiver, index);
    for (const field of _WAIVER_REQUIRED_FIELDS) {
      if (!nonEmpty(waiver[field])) {
        errors.push(
          `${label}：豁免缺少 ${field}（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
    const signature = waiver['signature'];
    if (typeof signature === 'string' && signature) {
      // 最终密码学验签由 waiver 模块负责；此处做结构格式检查。
      if (!/^hmac-sha256:[0-9a-fA-F]+$/.test(signature)) {
        errors.push(
          `${label}：豁免签名格式无效（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
    const approvedBy = waiver['approved_by'];
    if (
      Array.isArray(approvedBy) &&
      approvedBy.some(
        (item) => typeof item !== 'string' || item.trim().length === 0,
      )
    ) {
      errors.push(
        `${label}：approved_by 含空值（规则 ${pyStr(ruleId)}）`,
      );
    }
  });
  return errors;
}

function validateSchemaVersionProfile(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const profile = coverageProfile(artifacts);
  if (profile === null) return [];
  if (!RECOGNIZED_COVERAGE_PROFILES.has(profile)) {
    return [
      `未知 coverage_profile=${pyRepr(profile)}（规则 ${pyStr(ruleId)}）`,
    ];
  }
  const testCaseIr = artifacts['test_case_ir'];
  if (!isDict(testCaseIr)) return [];
  const rawVersion = testCaseIr['schema_version'];
  if (rawVersion === null || rawVersion === undefined) return [];
  const version = pyStr(rawVersion);
  if (profile === 'legacy') {
    // 唯一例外不存在：legacy 运行不得声称 2.0 用例 schema。
    if (version === '2.0') {
      return [
        `coverage_profile=legacy 与 test_case_ir.schema_version=2.0 ` +
          `不一致（规则 ${pyStr(ruleId)}）`,
      ];
    }
    return [];
  }
  if (profile === 'obligation-v1') {
    const hasLedger = isDict(artifacts['coverage_obligation_ir']);
    if (!hasLedger) {
      return [
        `coverage_profile=obligation-v1 但缺少 ` +
          `coverage_obligation_ir 台账（规则 ${pyStr(ruleId)}）`,
      ];
    }
    // 迁移过渡态：schema 1.0 可以接受，只要有台账承接 pending 义务。
    if (version === '1.0' || version === '2.0') return [];
    return [
      `coverage_profile=obligation-v1 与未知 ` +
        `test_case_ir.schema_version=${version} 不一致` +
        `（规则 ${pyStr(ruleId)}）`,
    ];
  }
  return [];
}

function validateWaiverRequiresResidualOwner(
  rule: Obj,
  artifacts: Obj,
): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  waiversOf(artifacts).forEach((waiver, index) => {
    const label = waiverLabel(waiver, index);
    if (!nonEmpty(waiver['residual_risk_owner'])) {
      errors.push(
        `${label}：豁免缺少 residual_risk_owner（规则 ${pyStr(ruleId)}）`,
      );
    }
    if (!nonEmpty(waiver['residual_risk'])) {
      errors.push(
        `${label}：豁免缺少 residual_risk（规则 ${pyStr(ruleId)}）`,
      );
    }
  });
  return errors;
}

function validateWaiverRequiresCompensatingVerification(
  rule: Obj,
  artifacts: Obj,
): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  waiversOf(artifacts).forEach((waiver, index) => {
    const label = waiverLabel(waiver, index);
    const entries = waiver['compensating_verification'];
    if (!Array.isArray(entries) || entries.length === 0) {
      errors.push(
        `${label}：豁免缺少 compensating_verification` +
          `（规则 ${pyStr(ruleId)}）`,
      );
      return;
    }
    for (const entry of entries) {
      if (!isDict(entry)) {
        errors.push(
          `${label}：compensating_verification 项不是对象` +
            `（规则 ${pyStr(ruleId)}）`,
        );
        continue;
      }
      if (
        typeof entry['type'] !== 'string' ||
        !_COMPENSATING_VERIFICATION_TYPES.has(entry['type'])
      ) {
        errors.push(
          `${label}：补偿性验证类型非法 ${pyRepr(entry['type'])}` +
            `（规则 ${pyStr(ruleId)}）`,
        );
      }
      if (!pyStr(firstTruthy(entry['description'], '')).trim()) {
        errors.push(
          `${label}：补偿性验证缺少 description` +
            `（规则 ${pyStr(ruleId)}）`,
        );
      }
      if (
        !pyStr(firstTruthy(entry['evidence_ref'], '')).trim() &&
        !pyStr(firstTruthy(entry['schedule'], '')).trim()
      ) {
        errors.push(
          `${label}：补偿性验证缺少 evidence_ref 或 schedule` +
            `（规则 ${pyStr(ruleId)}）`,
        );
      }
    }
  });
  return errors;
}

function validateCriticalWaiverTwoApprovers(
  rule: Obj,
  artifacts: Obj,
): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  waiversOf(artifacts).forEach((waiver, index) => {
    if (pyStr(firstTruthy(waiver['risk_level'], '')).toUpperCase() !== 'CRITICAL') {
      return;
    }
    const label = waiverLabel(waiver, index);
    const approvedBy = waiver['approved_by'];
    const approvers = Array.isArray(approvedBy)
      ? approvedBy.filter(
          (item) => typeof item === 'string' && item.trim().length > 0,
        )
      : [];
    if (approvers.length < 2) {
      errors.push(
        `${label}：CRITICAL 豁免需要至少两名批准人` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    } else if (new Set(approvers).size !== approvers.length) {
      errors.push(
        `${label}：CRITICAL 豁免批准人必须互不相同` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  });
  return errors;
}

function parseTimestamp(value: any): number | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  let text = value.trim();
  if (text.endsWith('Z')) {
    text = text.slice(0, -1) + '+00:00';
  }
  const match =
    /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?([+-]\d{2}:?\d{2})?$/.exec(
      text,
    );
  if (!match) return null;
  const [, datePart, timePart, offsetPart] = match;
  let normalized = datePart;
  if (timePart) normalized += 'T' + timePart;
  if (offsetPart) {
    normalized += offsetPart.includes(':')
      ? offsetPart
      : offsetPart.slice(0, 3) + ':' + offsetPart.slice(3);
  } else {
    normalized += timePart ? 'Z' : 'T00:00:00Z';
  }
  const millis = Date.parse(normalized);
  return Number.isNaN(millis) ? null : millis;
}

function referenceNow(rule: Obj, artifacts: Obj): number {
  for (const candidate of [rule['now'], artifacts['now']]) {
    const parsed = parseTimestamp(candidate);
    if (parsed !== null) return parsed;
  }
  return Date.now();
}

function validateWaiverNotExpired(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const now = referenceNow(rule, artifacts);
  const errors: string[] = [];
  waiversOf(artifacts).forEach((waiver, index) => {
    const label = waiverLabel(waiver, index);
    const expiresAt = parseTimestamp(waiver['expires_at']);
    if (expiresAt === null) {
      errors.push(
        `${label}：豁免缺少可解析的 expires_at（规则 ${pyStr(ruleId)}）`,
      );
    } else if (expiresAt <= now) {
      errors.push(`${label}：豁免已过期（规则 ${pyStr(ruleId)}）`);
    }
  });
  return errors;
}

function validateWaiverDigestMatches(rule: Obj, artifacts: Obj): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const rawLedger = artifacts['coverage_obligation_ir'];
  const ledger = isDict(rawLedger) ? rawLedger : {};
  const current = truthy(ledger['ledger_digest'])
    ? ledger['ledger_digest']
    : ledger['digest'];
  const errors: string[] = [];
  waiversOf(artifacts).forEach((waiver, index) => {
    const label = waiverLabel(waiver, index);
    const digest = waiver['ledger_digest'];
    if (typeof digest !== 'string' || digest.trim().length === 0) {
      errors.push(
        `${label}：豁免缺少 ledger_digest（规则 ${pyStr(ruleId)}）`,
      );
    } else if (
      typeof current === 'string' &&
      current.trim().length > 0 &&
      current !== digest
    ) {
      errors.push(
        `${label}：豁免 ledger_digest 与当前台账不一致` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
  });
  return errors;
}

function designersForWaiver(artifacts: Obj, waiver: Obj): Set<string> {
  const designers = new Set<string>();
  for (const field of _DESIGNER_FIELDS) {
    const value = waiver[field];
    if (typeof value === 'string' && value.trim().length > 0) {
      designers.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string' && item.trim().length > 0) {
          designers.add(item);
        }
      }
    }
  }
  const obligationIdValue = pyStr(firstTruthy(waiver['obligation_id'], ''));
  if (!obligationIdValue) return designers;
  for (const testCase of caseRows(artifacts)) {
    const ids = new Set(
      expectedList(testCase['coverage_obligation_ids']).map((item) =>
        pyStr(item),
      ),
    );
    if (!ids.has(obligationIdValue)) continue;
    for (const field of _DESIGNER_FIELDS) {
      const value = testCase[field];
      if (typeof value === 'string' && value.trim().length > 0) {
        designers.add(value);
      }
    }
  }
  return designers;
}

function validateWaiverSeparationOfDuties(
  rule: Obj,
  artifacts: Obj,
): string[] {
  const ruleId = getOr(rule, 'id', '<unknown>');
  const errors: string[] = [];
  waiversOf(artifacts).forEach((waiver, index) => {
    const label = waiverLabel(waiver, index);
    const approvedBy = waiver['approved_by'];
    const approvers = new Set<string>(
      Array.isArray(approvedBy)
        ? approvedBy.filter(
            (item): item is string =>
              typeof item === 'string' && item.trim().length > 0,
          )
        : [],
    );
    const owner = waiver['residual_risk_owner'];
    if (
      typeof owner === 'string' &&
      owner.trim().length > 0 &&
      approvers.has(owner)
    ) {
      errors.push(
        `${label}：批准人不能同时是 residual_risk_owner` +
          `（规则 ${pyStr(ruleId)}）`,
      );
    }
    const designers = designersForWaiver(artifacts, waiver);
    const conflict = [...approvers].filter((item) => designers.has(item));
    if (conflict.length > 0) {
      errors.push(
        `${label}：批准人不能同时是用例/义务设计者 ` +
          `${pyRepr(conflict.sort())}（规则 ${pyStr(ruleId)}）`,
      );
    }
  });
  return errors;
}

export const VALIDATORS: Record<string, Validator> = {
  requirement_source_refs_non_empty: validateRequirementSourceRefs,
  business_rule_source_refs_non_empty: validateBusinessRuleSourceRefs,
  case_expected_results_non_empty: validateCaseExpectedResults,
  boundary_point_exists_for_boundary_requirement: validateBoundaryPointExists,
  forbidden_terms_absent: validateForbiddenTerms,
  obligation_all_dispositioned: validateObligationAllDispositioned,
  covered_obligation_has_evidence: validateCoveredObligationHasEvidence,
  risk_obligation_status_complete: validateRiskObligationStatusComplete,
  boundary_coverage_complete: validateBoundaryCoverageComplete,
  decision_rule_coverage_complete: validateDecisionRuleCoverageComplete,
  state_transition_coverage_complete: validateStateTransitionCoverageComplete,
  permission_matrix_coverage_complete:
    validatePermissionMatrixCoverageComplete,
  data_lifecycle_coverage_complete: validateDataLifecycleCoverageComplete,
  interface_operation_coverage_complete:
    validateInterfaceOperationCoverageComplete,
  exception_coverage_complete: validateExceptionCoverageComplete,
  combinatorial_strength_met: validateCombinatorialStrengthMet,
  no_duplicate_obligation_disposition:
    validateNoDuplicateObligationDisposition,
  pending_blocks_high_risk: validatePendingBlocksHighRisk,
  waiver_approved_for_na: validateWaiverApprovedForNa,
  reviewer_obligations_addressed: validateReviewerObligationsAddressed,
  coverage_targets_declared: validateCoverageTargetsDeclared,
  // QA-CASE-101..112
  iso29119_fields_present: validateIso29119FieldsPresent,
  objective_traceable: validateObjectiveTraceable,
  precision_no_vague_terms: validatePrecisionNoVagueTerms,
  expected_results_verifiable: validateExpectedResultsVerifiable,
  test_data_specific: validateTestDataSpecific,
  preconditions_sufficient: validatePreconditionsSufficient,
  environment_present: validateEnvironmentPresent,
  postconditions_present: validatePostconditionsPresent,
  pass_fail_criteria_present: validatePassFailCriteriaPresent,
  case_intent_unique: validateCaseIntentUnique,
  case_conciseness: validateCaseConciseness,
  nine_criteria_self_check: validateNineCriteriaSelfCheck,
  // QA-TRACE-101..103
  obligation_traceability: validateObligationTraceability,
  risk_traceability: validateRiskTraceability,
  coverage_evidence_source_refs: validateCoverageEvidenceSourceRefs,
  // QA-GOV-001..009
  mandatory_rule_not_disabled: validateMandatoryRuleNotDisabled,
  waiver_signature_valid: validateWaiverSignatureValid,
  schema_version_profile: validateSchemaVersionProfile,
  waiver_requires_residual_owner: validateWaiverRequiresResidualOwner,
  waiver_requires_compensating_verification:
    validateWaiverRequiresCompensatingVerification,
  critical_waiver_two_approvers: validateCriticalWaiverTwoApprovers,
  waiver_not_expired: validateWaiverNotExpired,
  waiver_digest_matches: validateWaiverDigestMatches,
  waiver_separation_of_duties: validateWaiverSeparationOfDuties,
};

export function checkRuleCompliance(rule: Obj, artifacts: unknown): string[] {
  const errors: string[] = [];
  const data: Obj = isDict(artifacts) ? artifacts : {};
  let validations: any = getOr(rule, 'validation', []);
  if (!truthy(validations)) validations = [];
  if (typeof validations === 'string') validations = [validations];
  let names: any[];
  if (Array.isArray(validations)) {
    names = validations;
  } else if (isDict(validations)) {
    names = Object.keys(validations);
  } else {
    names = [];
  }
  for (const validation of names) {
    const validator = VALIDATORS[pyStr(validation)];
    if (validator === undefined) {
      errors.push(
        `规则 ${pyStr(rule['id'])}：未知 validation ${pyRepr(validation)}`,
      );
      continue;
    }
    errors.push(...validator(rule, data));
  }
  return errors;
}

/* 与 Python 模块同名的 snake_case 别名，供 CLI 等调用方使用。 */
export const load_rules = loadRules;
export const validate_rules = validateRules;
export const select_rules = selectRules;
export const load_rule_scopes = loadRuleScopes;
export const load_rule_layers = loadRuleLayers;
export const load_rule_layers_multi = loadRuleLayersMulti;
export const resolve_rule_conflicts = resolveRuleConflicts;
export const select_rules_layered = selectRulesLayered;
export const compute_case_intent_hash = computeCaseIntentHash;
export const check_rule_compliance = checkRuleCompliance;
