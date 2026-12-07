/** 覆盖项目录加载、校验、适用谓词与共享辅助（Python coverage.py 的 TS 移植）。 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { parse as parseYaml } from 'yaml';

import {
  ValueError,
  deepCopyPreservingNumbers,
  pyJsonDumps as pyJsonDumpsImpl,
  sha256Text,
} from './common.js';

export { ValueError } from './common.js';

export type Obj = Record<string, any>;

export const RISK_TIER_KEYS = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;

export function isDict(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isList(value: unknown): value is any[] {
  return Array.isArray(value);
}

/** Python 的真值语义：空字符串/空列表/空对象为假。 */
export function pyTruthy(value: any): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (value === true) return true;
  if (typeof value === 'string') return value.length > 0;
  if (typeof value === 'number') return value !== 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return true;
}

/** Python ``x or y``。 */
export function pyOr<T>(value: any, fallback: T): any {
  return pyTruthy(value) ? value : fallback;
}

/** Python ``value not in (None, "", [], {})``。 */
export function isNoneOrEmpty(value: any): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value === '';
  if (Array.isArray(value)) return value.length === 0;
  if (isDict(value)) return Object.keys(value).length === 0;
  return false;
}

/** Python ``str()`` 的常用标量语义。 */
export function pyStr(value: any): string {
  if (value === null || value === undefined) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return '[' + value.map(pyRepr).join(', ') + ']';
  if (isDict(value)) {
    return '{' + Object.keys(value).map((key) => `${pyRepr(key)}: ${pyRepr(value[key])}`).join(', ') + '}';
  }
  return String(value);
}

function pyStrRepr(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let body = '';
  for (const char of value) {
    if (char === '\\') body += '\\\\';
    else if (char === quote) body += '\\' + quote;
    else if (char === '\n') body += '\\n';
    else if (char === '\r') body += '\\r';
    else if (char === '\t') body += '\\t';
    else body += char;
  }
  return quote + body + quote;
}

/** Python ``repr()`` 的常用标量语义。 */
export function pyRepr(value: any): string {
  if (value === null || value === undefined) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (typeof value === 'string') return pyStrRepr(value);
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return '[' + value.map(pyRepr).join(', ') + ']';
  if (isDict(value)) {
    return '{' + Object.keys(value).map((key) => `${pyRepr(key)}: ${pyRepr(value[key])}`).join(', ') + '}';
  }
  return String(value);
}

/** Python ``==``（布尔与数字可相等，容器按值比较）。 */
export function pyEqual(left: any, right: any): boolean {
  const leftBool = typeof left === 'boolean';
  const rightBool = typeof right === 'boolean';
  if (leftBool || rightBool) {
    const leftNum = leftBool ? (left ? 1 : 0) : left;
    const rightNum = rightBool ? (right ? 1 : 0) : right;
    return leftNum === rightNum;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    return left.every((item, index) => pyEqual(item, right[index]));
  }
  if (isDict(left) && isDict(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every((key) => key in right && pyEqual(left[key], right[key]));
  }
  return left === right;
}

/** Python ``round(x, ndigits)``（半偶数舍入的常用实现）。 */
export function pyRound(value: number, ndigits: number): number {
  const factor = 10 ** ndigits;
  const scaled = value * factor;
  const lower = Math.floor(scaled);
  const diff = scaled - lower;
  let rounded: number;
  if (diff > 0.5) rounded = lower + 1;
  else if (diff < 0.5) rounded = lower;
  else rounded = lower % 2 === 0 ? lower : lower + 1;
  return rounded / factor;
}

/** Python ``math.ulp``。 */
export function mathUlp(value: number): number {
  let x = Math.abs(value);
  if (x === 0) return Number.MIN_VALUE;
  if (!Number.isFinite(x)) return x;
  const buffer = new DataView(new ArrayBuffer(8));
  buffer.setFloat64(0, x);
  const bits = buffer.getBigUint64(0);
  buffer.setBigUint64(0, bits + 1n);
  const next = buffer.getFloat64(0);
  return next - x;
}

export function pyIter(value: any): any[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return [...value];
  if (isDict(value)) return Object.keys(value);
  return [];
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 接受 ``sha256Text`` 带前缀或不带前缀的实现。 */
export function sha256HexCompat(text: string): string {
  const digest = sha256Text(text);
  return digest.startsWith('sha256:') ? digest.slice('sha256:'.length) : digest;
}

/**
 * Python ``json.dumps(..., ensure_ascii=False, sort_keys=True, default=str)``
 * 的默认分隔符形式（``", "`` / ``": "``）。
 */
export function pyJsonDumps(value: any, options: { defaultStr?: boolean } = {}): string {
  return pyJsonDumpsImpl(value, {
    sortKeys: true,
    default: options.defaultStr ? (item: unknown) => pyStr(item) : undefined,
  });
}

export function _dicts(value: any): Obj[] {
  return Array.isArray(value) ? value.filter(isDict) : [];
}

export function _requirements(artifacts: Obj, target?: Obj | null): Obj[] {
  const requirementIr = isDict(artifacts) ? artifacts['requirement_ir'] : null;
  let requirements = isDict(requirementIr) ? _dicts(requirementIr['requirements']) : [];
  if (isDict(target) && pyTruthy(target['id'])) {
    requirements = [target, ...requirements];
  }
  return requirements;
}

export function _rules(artifacts: Obj): Obj[] {
  const ruleIr = isDict(artifacts) ? artifacts['business_rule_ir'] : null;
  return isDict(ruleIr) ? _dicts(ruleIr['rules']) : [];
}

export function _models(artifacts: Obj): Obj[] {
  const modelIr = isDict(artifacts) ? artifacts['test_model_ir'] : null;
  return isDict(modelIr) ? _dicts(modelIr['models']) : [];
}

export function _interfaces(artifacts: Obj): Obj[] {
  const interfaceIr = isDict(artifacts) ? artifacts['interface_ir'] : null;
  return isDict(interfaceIr) ? _dicts(interfaceIr['interfaces']) : [];
}

export function _has_any_key(value: Obj, keys: readonly string[]): boolean {
  // 存在性优先于真值：min: 0、minimum: 0 等合法零值必须算作存在。
  return keys.some((key) => !isNoneOrEmpty(value[key]));
}

export function _predicate_always(_artifacts: Obj, _target: Obj): boolean {
  return true;
}

export function _predicate_has_ordered_boundary(artifacts: Obj, target: Obj): boolean {
  const boundaryKeys = [
    'min', 'max', 'length', 'min_length', 'max_length',
    'minLength', 'maxLength', 'range', 'pattern',
  ];
  for (const requirement of _requirements(artifacts, target)) {
    if (_dicts(requirement['boundaries']).some((boundary) => _has_any_key(boundary, boundaryKeys))) {
      return true;
    }
  }
  for (const iface of _interfaces(artifacts)) {
    for (const parameter of _dicts(iface['parameters'])) {
      if (_has_any_key(parameter, boundaryKeys)) return true;
      const schema = parameter['schema'];
      if (isDict(schema) && _has_any_key(schema, ['minimum', 'maximum', 'minLength', 'maxLength', 'pattern'])) {
        return true;
      }
    }
  }
  // 数据实体字段的数值 min/max 也是可推导的边界来源。
  for (const model of _models(artifacts)) {
    if (model['type'] !== 'data_relation') continue;
    for (const entity of _dicts(model['entities'])) {
      for (const field of _dicts(entity['fields'])) {
        const min = field['min'];
        const max = field['max'];
        if (typeof min === 'number' && typeof max === 'number' && Number.isFinite(min) && Number.isFinite(max)) {
          return true;
        }
      }
    }
  }
  return false;
}

export function _boundary_has_length(boundary: Obj): boolean {
  if (_has_any_key(boundary, ['min_length', 'max_length', 'minLength', 'maxLength'])) {
    return true;
  }
  const valueType = String(boundary['value_type'] || '').toLowerCase();
  return (
    ['string', 'text'].includes(valueType) &&
    _has_any_key(boundary, ['length', 'min_length', 'max_length', 'minLength', 'maxLength'])
  );
}

export function _boundary_has_decimal(boundary: Obj): boolean {
  if (_has_any_key(boundary, ['precision'])) return true;
  const valueType = String(boundary['value_type'] || '').toLowerCase();
  return ['decimal', 'money', 'currency'].includes(valueType);
}

export function _predicate_has_length_boundary(artifacts: Obj, target: Obj): boolean {
  for (const requirement of _requirements(artifacts, target)) {
    for (const boundary of _dicts(requirement['boundaries'])) {
      if (_boundary_has_length(boundary)) return true;
    }
  }
  return false;
}

export function _predicate_has_decimal_boundary(artifacts: Obj, target: Obj): boolean {
  for (const requirement of _requirements(artifacts, target)) {
    for (const boundary of _dicts(requirement['boundaries'])) {
      if (_boundary_has_decimal(boundary)) return true;
    }
  }
  return false;
}

export function _predicate_has_condition_combinations(artifacts: Obj, _target: Obj): boolean {
  if (_models(artifacts).some((model) => model['type'] === 'decision_table')) return true;
  return _rules(artifacts).some((rule) => _has_any_key(rule, ['conditions']));
}

export function _predicate_has_state_model(artifacts: Obj, target: Obj): boolean {
  if (_models(artifacts).some((model) => model['type'] === 'state_transition')) return true;
  return _requirements(artifacts, target).some((requirement) => _has_any_key(requirement, ['states']));
}

export function _predicate_has_roles(artifacts: Obj, target: Obj): boolean {
  if (_models(artifacts).some((model) => model['type'] === 'role_permission')) return true;
  return _requirements(artifacts, target).some((requirement) => _has_any_key(requirement, ['roles']));
}

export function _predicate_has_data_entity(artifacts: Obj, target: Obj): boolean {
  if (_models(artifacts).some((model) => model['type'] === 'data_relation')) return true;
  return _requirements(artifacts, target).some((requirement) =>
    _has_any_key(requirement, ['data_constraints', 'data_entities']),
  );
}

export function _predicate_has_parameter_model(artifacts: Obj, _target: Obj): boolean {
  if (_models(artifacts).some((model) => model['type'] === 'parameter_model')) return true;
  return _interfaces(artifacts).some((iface) => _dicts(iface['parameters']).length >= 3);
}

export function _predicate_has_interface_operation(artifacts: Obj, target: Obj): boolean {
  if (_interfaces(artifacts).length > 0) return true;
  return _requirements(artifacts, target).some((requirement) => _has_any_key(requirement, ['interfaces']));
}

export const AMBIGUITY_MARKERS = [
  '未定义', '未说明', '未明确', '未声明', '未明示',
  '未覆盖', '未指定', '未提供', '待确认', '未在文档定义',
];

/**
 * 需求/规则 IR 的 exceptions 可能被上游写入“某行为未定义”这类歧义描述。
 * 歧义应留在 ambiguities，不能算作具体异常路径。
 */
export function looks_like_ambiguity(text: string): boolean {
  return AMBIGUITY_MARKERS.some((marker) => text.includes(marker));
}

function _exception_is_not_ambiguity(value: any): boolean {
  let text: string | null = null;
  if (typeof value === 'string') {
    text = value;
  } else if (isDict(value)) {
    for (const key of ['description', 'text', 'message']) {
      if (typeof value[key] === 'string' && value[key]) {
        text = value[key];
        break;
      }
    }
  }
  // 空值/缺字段仍然需要生成 pending，不能被当成“不适用”。
  if (text === null) return true;
  return !looks_like_ambiguity(text);
}

export function _predicate_has_exception_path(artifacts: Obj, target: Obj): boolean {
  for (const requirement of _requirements(artifacts, target)) {
    for (const exception of pyIter(pyOr(requirement['exceptions'], []))) {
      if (_exception_is_not_ambiguity(exception)) return true;
    }
  }
  for (const rule of _rules(artifacts)) {
    for (const exception of pyIter(pyOr(rule['exceptions'], []))) {
      if (_exception_is_not_ambiguity(exception)) return true;
    }
  }
  return false;
}

export function _predicate_has_temporal_field(artifacts: Obj, target: Obj): boolean {
  if (
    _requirements(artifacts, target).some((requirement) =>
      _has_any_key(requirement, [
        'temporal_fields', 'date_fields', 'datetime_fields', 'expiry_fields', 'schedule_fields',
      ]),
    )
  ) {
    return true;
  }
  for (const requirement of _requirements(artifacts, target)) {
    for (const boundary of _dicts(requirement['boundaries'])) {
      const kind = String(boundary['kind'] || '').toLowerCase();
      if (['duration', 'elapsed_time', 'elapsed_time_observed', 'expiry', 'time'].includes(kind)) {
        return true;
      }
    }
  }
  const temporalTypes = new Set(['timestamp', 'datetime', 'date', 'time']);
  for (const model of _models(artifacts)) {
    if (model['type'] !== 'data_relation') continue;
    for (const entity of _dicts(model['entities'])) {
      for (const field of _dicts(entity['fields'])) {
        const type = String(field['type'] || '').toLowerCase();
        if (temporalTypes.has(type)) return true;
      }
    }
  }
  return false;
}

export function _predicate_has_locale_field(artifacts: Obj, target: Obj): boolean {
  return _requirements(artifacts, target).some((requirement) =>
    _has_any_key(requirement, ['locale_fields', 'currency_fields', 'language_fields']),
  );
}

export function _predicate_has_file_field(artifacts: Obj, target: Obj): boolean {
  return _requirements(artifacts, target).some((requirement) =>
    _has_any_key(requirement, ['file_fields', 'upload_fields', 'download_fields']),
  );
}

export function _predicate_has_event_contract(artifacts: Obj, target: Obj): boolean {
  if (pyOr(artifacts['event_contract_ir'], null) || pyOr(artifacts['event_ir'], null)) return true;
  return _requirements(artifacts, target).some((requirement) =>
    _has_any_key(requirement, ['events', 'event_contract']),
  );
}

export function _predicate_has_nonfunctional(artifacts: Obj, target: Obj): boolean {
  return _requirements(artifacts, target).some((requirement) => requirement['type'] === 'nonfunctional');
}

export function _predicate_has_security(artifacts: Obj, target: Obj): boolean {
  if (
    _requirements(artifacts, target).some((requirement) =>
      _has_any_key(requirement, ['security', 'security_requirements', 'sensitive_data']),
    )
  ) {
    return true;
  }
  if (_interfaces(artifacts).some((iface) => _has_any_key(iface, ['security']))) {
    return true;
  }
  // 角色/权限模型与需求角色声明本身就是认证/授权信号。
  if (_models(artifacts).some((model) => model['type'] === 'role_permission')) {
    return true;
  }
  return _requirements(artifacts, target).some((requirement) =>
    _has_any_key(requirement, ['roles']),
  );
}

export function _predicate_has_history(artifacts: Obj, _target: Obj): boolean {
  for (const key of ['experience_context', 'experience']) {
    const context = artifacts[key];
    if (isDict(context) && _has_any_key(context, ['defect_patterns', 'patterns', 'lessons'])) {
      return true;
    }
  }
  return false;
}

/** strategy_ir.coverage_exclusions 的结构化 scope 排除项。 */
export function scope_exclusions(artifacts: Obj): Obj[] {
  const strategy = artifacts['strategy_ir'];
  if (!isDict(strategy)) return [];
  const raw = strategy['coverage_exclusions'];
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (entry): entry is Obj =>
      isDict(entry) &&
      typeof entry['family'] === 'string' &&
      entry['family'].length > 0,
  );
}

export function matching_scope_exclusion(
  exclusions: Obj[],
  family: string,
  dimensionId: string,
): Obj | null {
  for (const entry of exclusions) {
    if (entry['family'] !== family) continue;
    const dimension = entry['dimension_id'];
    if (
      dimension === undefined ||
      dimension === null ||
      dimension === '' ||
      pyStr(dimension) === dimensionId
    ) {
      return entry;
    }
  }
  return null;
}

export function scope_exclusion_disposition(entry: Obj): Obj {
  return {
    requested: 'not_applicable',
    rationale: pyStr(pyOr(entry['reason'], 'strategy out_of_scope')),
    source_refs: pyIter(pyOr(entry['source_refs'], [])),
  };
}

export type Predicate = (artifacts: Obj, target: Obj) => boolean;

export const PREDICATES: Record<string, Predicate> = {
  always: _predicate_always,
  has_ordered_boundary: _predicate_has_ordered_boundary,
  has_length_boundary: _predicate_has_length_boundary,
  has_decimal_boundary: _predicate_has_decimal_boundary,
  has_condition_combinations: _predicate_has_condition_combinations,
  has_state_model: _predicate_has_state_model,
  has_roles: _predicate_has_roles,
  has_data_entity: _predicate_has_data_entity,
  has_parameter_model: _predicate_has_parameter_model,
  has_interface_operation: _predicate_has_interface_operation,
  has_exception_path: _predicate_has_exception_path,
  has_temporal_field: _predicate_has_temporal_field,
  has_locale_field: _predicate_has_locale_field,
  has_file_field: _predicate_has_file_field,
  has_event_contract: _predicate_has_event_contract,
  has_nonfunctional: _predicate_has_nonfunctional,
  has_security: _predicate_has_security,
  has_history: _predicate_has_history,
};

export function _validate_required_evidence(dimension: Obj, dimensionId: string, errors: string[]): void {
  const evidence = dimension['required_evidence'];
  if (!Array.isArray(evidence) || evidence.length === 0) {
    errors.push(`维度 ${dimensionId}：required_evidence 必须是非空列表`);
    return;
  }
  for (const entry of evidence) {
    if (typeof entry === 'string') {
      if (!entry) errors.push(`维度 ${dimensionId}：required_evidence 字段名不能为空`);
    } else if (isDict(entry)) {
      if (typeof entry['field'] !== 'string' || !entry['field']) {
        errors.push(`维度 ${dimensionId}：required_evidence 缺少 field`);
      }
    } else {
      errors.push(`维度 ${dimensionId}：required_evidence 项必须是字符串或对象`);
    }
  }
}

export function _validate_risk_tiers(
  dimension: Obj,
  dimensionId: string,
  coverageItemIds: Set<string>,
  errors: string[],
): void {
  const riskTiers = dimension['risk_tiers'];
  if (!isDict(riskTiers) || Object.keys(riskTiers).length === 0) {
    errors.push(`维度 ${dimensionId}：risk_tiers 必须是非空对象`);
    return;
  }
  for (const [tier, value] of Object.entries(riskTiers)) {
    if (!(RISK_TIER_KEYS as readonly string[]).includes(tier)) {
      errors.push(`维度 ${dimensionId}：非法 risk tier ${pyRepr(tier)}`);
      continue;
    }
    if (value === 'all') continue;
    if (!Array.isArray(value)) {
      errors.push(`维度 ${dimensionId}：risk_tiers[${tier}] 必须是 all 或列表`);
      continue;
    }
    for (const itemId of value) {
      if (typeof itemId !== 'string' || !coverageItemIds.has(itemId)) {
        errors.push(`维度 ${dimensionId}：risk_tiers[${tier}] 引用未知覆盖项 ${pyRepr(itemId)}`);
      }
    }
  }
}

export function _validate_dimension(dimension: any, familyId: string, seen: Set<string>, errors: string[]): void {
  if (!isDict(dimension)) {
    errors.push(`family ${familyId}：dimension 必须是对象`);
    return;
  }
  const dimensionId = dimension['id'];
  if (typeof dimensionId !== 'string' || !dimensionId) {
    errors.push(`family ${familyId}：dimension 缺少 id`);
    return;
  }
  if (seen.has(dimensionId)) {
    errors.push(`family ${familyId}：dimension ID 重复 ${dimensionId}`);
    return;
  }
  seen.add(dimensionId);

  for (const field of ['technique']) {
    if (typeof dimension[field] !== 'string' || !dimension[field]) {
      errors.push(`维度 ${dimensionId}：缺少 ${field}`);
    }
  }
  const appliesWhen = dimension['applies_when'];
  if (typeof appliesWhen !== 'string' || !(appliesWhen in PREDICATES)) {
    errors.push(`维度 ${dimensionId}：未知谓词 ${pyRepr(appliesWhen)}`);
  }

  const items = dimension['coverage_items'];
  if (!Array.isArray(items) || items.length === 0) {
    errors.push(`维度 ${dimensionId}：coverage_items 必须是非空列表`);
    return;
  }
  const coverageItemIds = new Set<string>();
  for (const item of items) {
    if (!isDict(item)) {
      errors.push(`维度 ${dimensionId}：coverage_item 必须是对象`);
      continue;
    }
    const itemId = item['id'];
    if (typeof itemId !== 'string' || !itemId) {
      errors.push(`维度 ${dimensionId}：coverage_item 缺少 id`);
      continue;
    }
    if (coverageItemIds.has(itemId)) {
      errors.push(`维度 ${dimensionId}：coverage_item ID 重复 ${itemId}`);
      continue;
    }
    coverageItemIds.add(itemId);
    if (typeof item['label'] !== 'string' || !item['label']) {
      errors.push(`维度 ${dimensionId}：coverage_item ${itemId} 缺少 label`);
    }
  }

  _validate_required_evidence(dimension, dimensionId, errors);
  _validate_risk_tiers(dimension, dimensionId, coverageItemIds, errors);
}

export function load_catalog_dict(catalog: any): Obj {
  const errors: string[] = [];
  if (!isDict(catalog)) {
    throw new ValueError('目录必须是对象');
  }
  for (const field of ['catalog_version', 'families']) {
    if (!(field in catalog)) errors.push(`目录缺少 ${field}`);
  }
  if (catalog['catalog_version'] !== null && catalog['catalog_version'] !== undefined && typeof catalog['catalog_version'] !== 'string') {
    errors.push('catalog_version 必须是字符串');
  }

  const predicates = catalog['predicates'];
  if (predicates !== null && predicates !== undefined) {
    if (!isDict(predicates)) {
      errors.push('predicates 必须是对象');
    } else {
      for (const name of Object.keys(predicates)) {
        if (!(name in PREDICATES)) errors.push(`predicates 声明了未实现的谓词 ${pyRepr(name)}`);
      }
    }
  }

  let families = catalog['families'];
  if (!Array.isArray(families)) {
    errors.push('families 必须是列表');
    families = [];
  }
  if (families.length === 0) errors.push('families 不能为空');

  const seenFamilies = new Set<string>();
  for (const family of families) {
    if (!isDict(family)) {
      errors.push('family 必须是对象');
      continue;
    }
    const familyId = family['id'];
    if (typeof familyId !== 'string' || !familyId) {
      errors.push('family 缺少 id');
      continue;
    }
    if (seenFamilies.has(familyId)) {
      errors.push(`family ID 重复 ${familyId}`);
      continue;
    }
    seenFamilies.add(familyId);
    const dimensions = family['dimensions'];
    if (!Array.isArray(dimensions) || dimensions.length === 0) {
      errors.push(`family ${familyId}：dimensions 必须是非空列表`);
      continue;
    }
    const seenDimensions = new Set<string>();
    for (const dimension of dimensions) {
      _validate_dimension(dimension, familyId, seenDimensions, errors);
    }
  }

  if (errors.length > 0) {
    throw new ValueError('目录校验失败：' + errors.join('；'));
  }
  return catalog;
}

export function load_catalog(path: string): Obj {
  return load_catalog_dict(parseYaml(readText(path)));
}

export function evaluate_predicate(name: string, artifacts: Obj, target: Obj): boolean {
  const predicate = PREDICATES[name];
  if (predicate === undefined) {
    throw new ValueError(`未知谓词 ${pyRepr(name)}`);
  }
  return Boolean(predicate(artifacts, target));
}

// ---------------------------------------------------------------------------
// 义务生成核心常量
// ---------------------------------------------------------------------------

export const PRIORITY_TIERS: Record<string, string> = {
  P0: 'CRITICAL',
  P1: 'HIGH',
  P2: 'MEDIUM',
  P3: 'LOW',
};
export const TIER_RANK: Record<string, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

export const _STATUS_ACTIVE = 'active';
export const _STATUS_DEPRECATED = 'deprecated';
export const _STATUS_PENDING = 'pending_confirmation';

export const _FIELD_MATCH_DEFAULTS: Record<string, string> = {
  requirement_id: 'equals',
  boundary_field: 'equals',
  boundary_value: 'equals',
  condition_values: 'equals',
  from_state: 'equals',
  event: 'equals',
  to_state: 'equals',
  role: 'equals',
  action: 'equals',
  owner: 'equals',
  operation_id: 'equals',
  operation: 'equals',
  expected_status: 'equals',
  expected_result: 'equals',
  expected_effect: 'equals',
  test_point_id: 'non_empty',
  input_partition: 'non_empty',
  expected_outcome: 'non_empty',
  expected_action: 'non_empty',
  invalid_input: 'non_empty',
  failure_mode: 'non_empty',
  expected_error: 'non_empty',
  expected_recovery: 'non_empty',
  expected_schema: 'non_empty',
  expected_state: 'non_empty',
  method: 'equals',
  path: 'equals',
  parameter_name: 'equals',
  status_code: 'equals',
  allowed_values: 'enum',
  expected_format: 'equals',
  parameter_values: 'equals',
  entity: 'equals',
  constraint_type: 'equals',
  security_control: 'non_empty',
  temporal_field: 'equals',
  timezone: 'equals',
  locale_field: 'equals',
  expected_behavior: 'non_empty',
};

export const _TARGET_KEY_IGNORED = new Set([
  'type', 'id', 'requirement_id', 'requirement_ids', 'priority', 'interface_criticality',
]);

export function typed_target_key(target: any): string {
  const value = isDict(target) ? target : {};
  const targetType = pyOr(value['type'], 'target');
  const targetId = pyOr(value['id'], '');

  if (targetType === 'requirement' && value['exception'] !== null && value['exception'] !== undefined) {
    return `requirement:${pyStr(targetId)}|exception=${pyStr(value['exception'])}`;
  }

  if (targetType === 'business_rule') {
    const parts = [
      `business_rule:${pyStr(targetId)}`,
      `condition=${pyStr('condition' in value ? value['condition'] : 0)}`,
    ];
    if (value['exception'] !== null && value['exception'] !== undefined) {
      parts.push(`exception=${pyStr(value['exception'])}`);
    }
    return parts.join('|');
  }

  if (targetType === 'requirement') {
    return `requirement:${pyStr(targetId)}|field=${pyStr(pyOr(value['field'], ''))}`;
  }

  if (targetType === 'state') {
    const parts = [`state:${pyStr(targetId)}`];
    for (const key of ['from', 'to', 'event']) {
      if (key in value) {
        const item = value[key];
        parts.push(`${key}=${item === null || item === undefined ? 'null' : pyStr(item)}`);
      }
    }
    const extraKeys = Object.keys(value)
      .filter((key) => !_TARGET_KEY_IGNORED.has(key) && !['from', 'to', 'event'].includes(key))
      .sort();
    for (const key of extraKeys) {
      parts.push(`${key}=${pyStr(value[key])}`);
    }
    return parts.join('|');
  }

  const parts = [`${pyStr(targetType)}:${pyStr(targetId)}`];
  const keys = Object.keys(value).filter((key) => !_TARGET_KEY_IGNORED.has(key)).sort();
  for (const key of keys) {
    parts.push(`${key}=${pyStr(value[key])}`);
  }
  return parts.join('|');
}

export function compute_obligation_id(
  family: string,
  targetKey: string,
  dimensionId: string,
  coverageItem: string,
): string {
  const payload = `${targetKey}|${dimensionId}|${coverageItem}`;
  const digest = sha256Hex(payload).slice(0, 12);
  return `COB-${family.toUpperCase()}-${digest}`;
}

export function _item_status(item: any): string {
  if (!isDict(item)) return _STATUS_ACTIVE;
  if (item['deprecated'] === true) return _STATUS_DEPRECATED;
  const status = item['status'];
  if ([_STATUS_ACTIVE, _STATUS_DEPRECATED, _STATUS_PENDING].includes(status)) return status;
  return _STATUS_ACTIVE;
}

export function _is_pending(item: any): boolean {
  return _item_status(item) === _STATUS_PENDING;
}

export function _eligible(items: Iterable<any>): Obj[] {
  return [...items].filter((item) => isDict(item) && _item_status(item) !== _STATUS_DEPRECATED);
}

export function _requirement_ids_of(source: any, options: { includeSelf?: boolean } = {}): string[] {
  if (!isDict(source)) return [];
  const ids: string[] = [];
  // 模型产物按 schema 使用 related_requirements；义务台账使用 requirement_ids。
  // 两者是同一语义，必须都识别，否则模型推导的义务会丢失需求追溯与风险分层。
  for (const key of ['requirement_ids', 'related_requirements']) {
    for (const item of pyIter(pyOr(source[key], []))) {
      if (typeof item === 'string' && item) ids.push(item);
    }
  }
  const requirementId = source['requirement_id'];
  if (typeof requirementId === 'string' && requirementId) ids.push(requirementId);
  if (options.includeSelf && typeof source['id'] === 'string' && source['id']) {
    ids.push(source['id']);
  }
  return [...new Set(ids)].sort();
}

export function _target_ids(artifacts: Obj, target: any): Set<string> {
  const ids = new Set<string>();
  const value = isDict(target) ? target : {};
  if (pyTruthy(value['id'])) ids.add(pyStr(value['id']));
  if (pyTruthy(value['requirement_id'])) ids.add(pyStr(value['requirement_id']));
  for (const requirementId of pyIter(pyOr(value['requirement_ids'], []))) {
    if (typeof requirementId === 'string' && requirementId) ids.add(requirementId);
  }
  if (value['type'] === 'business_rule' && pyTruthy(value['id'])) {
    for (const rule of _rules(artifacts)) {
      if (rule['id'] === value['id']) {
        for (const requirementId of pyIter(pyOr(rule['requirement_ids'], []))) {
          ids.add(pyStr(requirementId));
        }
      }
    }
  }
  return ids;
}

export function _target_priorities(artifacts: Obj, target: any): string[] {
  const value = isDict(target) ? target : {};
  const priorities: string[] = [];
  if (pyTruthy(value['priority']) && value['priority'] in PRIORITY_TIERS) {
    priorities.push(value['priority']);
  }
  const requirementIds = _target_ids(artifacts, value);
  for (const requirement of _requirements(artifacts)) {
    if (
      requirementIds.has(requirement['id']) &&
      pyTruthy(requirement['priority']) &&
      requirement['priority'] in PRIORITY_TIERS
    ) {
      priorities.push(requirement['priority']);
    }
  }
  return priorities;
}

export function _interface_criticality_tier(target: any): string | null {
  if (!isDict(target)) return null;
  for (const key of ['interface_criticality', 'criticality']) {
    const value = target[key];
    if (typeof value === 'string' && value.trim().toUpperCase() in TIER_RANK) {
      return value.trim().toUpperCase();
    }
  }
  return null;
}

export function determine_tier(artifacts: Obj, target: Obj, options: { includeRisk?: boolean } = {}): string {
  const sourceArtifacts = isDict(artifacts) ? artifacts : {};
  const tiers: string[] = [];

  for (const priority of _target_priorities(sourceArtifacts, target)) {
    const tier = PRIORITY_TIERS[priority];
    if (tier) tiers.push(tier);
  }

  const strategy = sourceArtifacts['strategy_ir'];
  if (isDict(strategy) && pyTruthy(strategy['risk_level']) && strategy['risk_level'] in TIER_RANK) {
    tiers.push(strategy['risk_level']);
  }

  const interfaceTier = _interface_criticality_tier(target);
  if (interfaceTier) tiers.push(interfaceTier);

  if (options.includeRisk) {
    const riskIr = sourceArtifacts['risk_ir'];
    const targetIds = _target_ids(sourceArtifacts, target);
    for (const risk of isDict(riskIr) ? _dicts(riskIr['risks']) : []) {
      if (!(pyTruthy(risk['level']) && risk['level'] in TIER_RANK)) continue;
      const affected = new Set(pyIter(pyOr(risk['affected_requirements'], [])).map((item) => pyStr(item)));
      let intersects = false;
      for (const id of targetIds) {
        if (affected.has(id)) {
          intersects = true;
          break;
        }
      }
      if (intersects) tiers.push(risk['level']);
    }
  }

  if (tiers.length === 0) return 'MEDIUM';
  let best = tiers[0];
  for (const tier of tiers) {
    if (TIER_RANK[tier] > TIER_RANK[best]) best = tier;
  }
  return best;
}

export function _items_for_tier(dimension: Obj, tier: string): Obj[] {
  const items = _dicts(dimension['coverage_items']);
  const riskTiers = dimension['risk_tiers'];
  let selected: any = 'all';
  if (isDict(riskTiers)) selected = riskTiers[tier] ?? 'all';
  if (selected === 'all' || !Array.isArray(selected)) return items;
  const allowed = new Set(selected);
  return items.filter((item) => allowed.has(item['id']));
}

export function _required_evidence(dimension: Obj, expectedValues: Obj): Obj[] {
  const evidence: Obj[] = [];
  for (const entry of pyIter(pyOr(dimension['required_evidence'], []))) {
    let field: any;
    let explicitMatch: any;
    if (typeof entry === 'string') {
      field = entry;
      explicitMatch = null;
    } else if (isDict(entry)) {
      field = entry['field'];
      explicitMatch = entry['match'];
    } else {
      continue;
    }
    if (typeof field !== 'string' || !field) continue;
    let match = pyOr(explicitMatch, _FIELD_MATCH_DEFAULTS[field] ?? 'present');
    if (['equals', 'enum'].includes(match) && !(field in expectedValues)) {
      // 没有可推导值时不能假装是精确匹配。
      match = 'present';
    }
    evidence.push({ field, match });
  }
  return evidence;
}

export function _make_raw(options: {
  family: string;
  dimension: Obj;
  coverageItem: string;
  target: Obj;
  sourceRefs: any;
  status?: string;
  expectedValues?: Obj | null;
  question?: string | null;
}): Obj {
  const raw: Obj = {
    family: options.family,
    dimension_id: options.dimension['id'],
    coverage_item: options.coverageItem,
    target: { ...options.target },
    source_refs: Array.isArray(options.sourceRefs) ? options.sourceRefs : [],
    status: options.status ?? 'uncovered',
  };
  if (pyTruthy(options.expectedValues)) raw['expected_values'] = options.expectedValues;
  if (pyTruthy(options.question)) raw['question'] = options.question;
  return raw;
}

export function _pending_question(reqId: string): string {
  return `需求 ${reqId} 状态为 pending_confirmation，请确认需求后再生成覆盖义务。`;
}

export function _stable_source_refs(section: string): Obj[] {
  return [{ document: 'coverage/catalog.yaml', section }];
}

export function _finalize_obligation(raw: Obj, dimension: Obj, riskLevel: string): Obj {
  const family = raw['family'];
  const target = raw['target'];
  const expectedValues = pyOr(raw['expected_values'], {});
  const status = raw['status'] ?? 'uncovered';
  let sourceRefs = pyOr(raw['source_refs'], []);
  if (!Array.isArray(sourceRefs) || sourceRefs.length === 0) {
    sourceRefs = _stable_source_refs(`${family}:${dimension['id'] ?? ''}:${raw['coverage_item']}`);
  }
  const obligation: Obj = {
    obligation_id: compute_obligation_id(
      family,
      typed_target_key(target),
      dimension['id'] ?? '',
      raw['coverage_item'],
    ),
    origin: 'catalog',
    family,
    dimension_id: dimension['id'],
    coverage_item: raw['coverage_item'],
    technique: dimension['technique'],
    target,
    risk_level: riskLevel,
    required_evidence: _required_evidence(dimension, expectedValues),
    source_refs: sourceRefs,
    status,
    covered_by: { test_point_ids: [], test_case_ids: [] },
    disposition: null,
  };
  if (pyTruthy(expectedValues)) obligation['expected_values'] = expectedValues;
  if (status === 'pending') {
    obligation['question'] = pyOr(raw['question'], '来源信息不足，无法生成覆盖义务。');
  }
  return obligation;
}

function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

export function _json_copy(value: any): any {
  return deepCopyPreservingNumbers(value);
}
