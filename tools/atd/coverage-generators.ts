/** 覆盖义务生成器（Python coverage.py 的 TS 移植）。 */
import {
  Obj,
  ValueError,
  TIER_RANK,
  _dicts,
  _eligible,
  _finalize_obligation,
  _has_any_key,
  _interfaces,
  _is_pending,
  _items_for_tier,
  _make_raw,
  _models,
  _pending_question,
  _requirements,
  _requirement_ids_of,
  _rules,
  _stable_source_refs,
  isDict,
  isNoneOrEmpty,
  mathUlp,
  pyEqual,
  pyIter,
  pyJsonDumps,
  pyOr,
  pyRepr,
  pyStr,
  pyTruthy,
  typed_target_key,
  evaluate_predicate,
  load_catalog_dict,
  determine_tier,
  _boundary_has_decimal,
  _boundary_has_length,
  _interface_criticality_tier,
  looks_like_ambiguity,
  matching_scope_exclusion,
  scope_exclusions,
  scope_exclusion_disposition,
} from './coverage-core.js';

export class KeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyError';
  }
}

function pyIn(value: any, collection: any): boolean {
  if (Array.isArray(collection)) return collection.some((item) => pyEqual(item, value));
  if (isDict(collection)) return Object.keys(collection).includes(value);
  return false;
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function sortedStrings(values: Iterable<string>): string[] {
  return [...values].sort(compareStrings);
}

function listContains(values: any[], value: any): boolean {
  return values.some((item) => pyEqual(item, value));
}

// ---------------------------------------------------------------------------
// requirement / functional
// ---------------------------------------------------------------------------

export function _generate_requirement(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const family = 'requirement';
  const dimensionId = dimension['id'];
  const obligations: Obj[] = [];
  for (const requirement of _eligible(_requirements(artifacts))) {
    const reqId = pyOr(requirement['id'], '');
    const target = { type: 'requirement', id: reqId };
    const itemIds = new Set(itemsForTier(target).map((item) => item['id']));
    const pendingSource = _is_pending(requirement);
    const sourceRefs = pyOr(requirement['source_refs'], []);

    if (dimensionId === 'REQ') {
      if (!itemIds.has('requirement')) continue;
      obligations.push(_make_raw({
        family,
        dimension,
        coverageItem: 'requirement',
        target,
        sourceRefs,
        status: pendingSource ? 'pending' : 'uncovered',
        expectedValues: { requirement_id: reqId },
        question: pendingSource ? _pending_question(reqId) : null,
      }));
    } else if (dimensionId === 'AC') {
      if (!itemIds.has('acceptance_criterion')) continue;
      const criteria = Array.isArray(requirement['acceptance_criteria'])
        ? requirement['acceptance_criteria']
        : [];
      if (criteria.length === 0) {
        obligations.push(_make_raw({
          family,
          dimension,
          coverageItem: 'acceptance_criterion',
          target,
          sourceRefs,
          status: 'pending',
          expectedValues: { requirement_id: reqId },
          question: `需求 ${reqId} 缺少 acceptance_criteria，无法生成验收标准覆盖义务。`,
        }));
        continue;
      }
      for (let index = 0; index < criteria.length; index += 1) {
        const criterionTarget = { type: 'acceptance_criterion', id: reqId, index };
        obligations.push(_make_raw({
          family,
          dimension,
          coverageItem: 'acceptance_criterion',
          target: criterionTarget,
          sourceRefs,
          status: pendingSource ? 'pending' : 'uncovered',
          expectedValues: { requirement_id: reqId },
          question: pendingSource ? _pending_question(reqId) : null,
        }));
      }
    }
  }
  return obligations;
}

// ---------------------------------------------------------------------------
// boundary
// ---------------------------------------------------------------------------

export const _BVA_ITEMS = ['min', 'min_inside', 'min_outside', 'max', 'max_inside', 'max_outside'];
export const _LENGTH_ITEMS = ['min_length', 'max_length', 'max_length_plus_one'];
export const _DECIMAL_ITEMS = ['precision'];
export const _COLLECTION_ITEMS = ['empty', 'single', 'max', 'max_plus_one'];
export const _COLLECTION_MAX_KEYS = [
  'max_items', 'maxItems', 'max_size', 'maxSize',
  'maxElements', 'cardinality', 'max_length', 'maxLength',
];
export const _BOUNDARY_DIMENSIONS = new Set(['BVA', 'LENGTH', 'DECIMAL', 'COLLECTION']);

export function _first_present(value: Obj, keys: readonly string[]): [boolean, any] {
  for (const key of keys) {
    if (key in value && value[key] !== null && value[key] !== undefined) {
      return [true, value[key]];
    }
  }
  return [false, null];
}

export function _shift(value: any, delta: number): any {
  if (typeof value === 'boolean' || typeof value !== 'number') {
    throw new TypeError('non-numeric boundary');
  }
  return value + delta;
}

export function _numeric(value: any): number | null {
  if (typeof value === 'boolean' || typeof value !== 'number') return null;
  if (!Number.isFinite(value)) return null;
  return value;
}

export function _bva_step(
  boundary: Obj,
  lower: any,
  upper: any,
  hasLower: boolean,
  hasUpper: boolean,
): number | null {
  const multipleOf = _numeric(boundary['multiple_of']);
  if (multipleOf !== null && multipleOf > 0) return multipleOf;

  const precision = boundary['precision'];
  if (typeof precision === 'number' && Number.isInteger(precision) && precision >= 0) {
    return 10 ** -precision;
  }

  if (hasLower && hasUpper) {
    const low = _numeric(lower);
    const high = _numeric(upper);
    if (low === null || high === null || high <= low) {
      // 退化或非数值区间没有安全的“内侧”样本。
      return null;
    }
    if (Number.isInteger(low) && Number.isInteger(high)) return 1;
    return (high - low) / 2;
  }

  const value = hasLower ? lower : upper;
  const numeric = _numeric(value);
  if (numeric === null) return null;
  if (Number.isInteger(numeric)) return 1;
  try {
    const step = mathUlp(numeric);
    return step > 0 ? step : null;
  } catch {
    return null;
  }
}

export function _boundary_value(
  itemId: string,
  lower: any,
  upper: any,
  boundary: Obj,
  hasLower: boolean,
  hasUpper: boolean,
): any {
  const inclusiveMin = 'inclusive_min' in boundary ? boundary['inclusive_min'] : true;
  const inclusiveMax = 'inclusive_max' in boundary ? boundary['inclusive_max'] : true;
  if (itemId === 'min') return lower;
  if (itemId === 'max') return upper;
  if (itemId === 'min_outside' && !inclusiveMin) return lower;
  if (itemId === 'max_outside' && !inclusiveMax) return upper;

  const step = _bva_step(boundary, lower, upper, hasLower, hasUpper);
  if (step === null || step <= 0) throw new ValueError('no safe boundary step');

  if (itemId === 'min_inside') {
    const value = _shift(lower, step);
    if (hasUpper) {
      if (value > upper || (value === upper && !inclusiveMax)) {
        throw new ValueError('min_inside outside range');
      }
    }
    return value;
  }
  if (itemId === 'min_outside') return _shift(lower, -step);
  if (itemId === 'max_inside') {
    const value = _shift(upper, -step);
    if (hasLower) {
      if (value < lower || (value === lower && !inclusiveMin)) {
        throw new ValueError('max_inside outside range');
      }
    }
    return value;
  }
  if (itemId === 'max_outside') return _shift(upper, step);
  throw new KeyError(itemId);
}

export function _collection_max(value: Obj): number | null {
  for (const key of _COLLECTION_MAX_KEYS) {
    const candidate = value[key];
    if (typeof candidate === 'number' && !Number.isNaN(candidate)) return candidate;
  }
  return null;
}

export function _collection_sources(artifacts: Obj): Obj[] {
  const sources: Obj[] = [];
  for (const entry of _data_source_entries(artifacts)) {
    const entity = pyOr(entry['entity'], {});
    sources.push({
      id: entry['name'],
      field: entry['name'],
      max: _collection_max(entity),
      source: pyOr(entry['source'], entity),
      source_refs: pyOr(entry['source_refs'], []),
      requirement_ids: _entry_requirement_ids(entry),
      pending: _is_pending(entry['source']),
    });
  }
  for (const requirement of _eligible(_requirements(artifacts))) {
    for (const boundary of _dicts(requirement['boundaries'])) {
      if (!(boundary['collection'] === true || _collection_max(boundary) !== null)) continue;
      const field = pyOr(boundary['field'], boundary['name']);
      sources.push({
        id: pyStr(pyOr(pyOr(field, boundary['id']), '')),
        field,
        max: _collection_max(boundary),
        source: requirement,
        source_refs: pyOr(requirement['source_refs'], []),
        requirement_ids: _requirement_ids_of(requirement, { includeSelf: true }),
        pending: _is_pending(requirement),
      });
    }
  }
  for (const iface of _eligible(_interfaces(artifacts))) {
    for (const parameter of _dicts(iface['parameters'])) {
      const schema = isDict(parameter['schema']) ? parameter['schema'] : {};
      let maxValue = _collection_max(parameter);
      if (maxValue === null) maxValue = _collection_max(schema);
      const isArray =
        ['array', 'list'].includes(schema['type']) || ['array', 'list'].includes(parameter['type']);
      if (!isArray && maxValue === null) continue;
      sources.push({
        id: pyStr(pyOr(parameter['name'], iface['id'] ?? '')),
        field: parameter['name'],
        max: maxValue,
        source: iface,
        source_refs: pyOr(iface['source_refs'], []),
        requirement_ids: _requirement_ids_of(iface),
        pending: _is_pending(iface),
      });
    }
  }
  return sources.filter((source) => pyTruthy(source['field']));
}

export function _generate_collection(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const obligations: Obj[] = [];
  const sources = _collection_sources(artifacts);
  if (sources.length === 0) {
    const target = { type: 'collection', id: 'collection' };
    const selected = new Set(itemsForTier(target).map((item) => item['id']));
    for (const itemId of _COLLECTION_ITEMS) {
      if (!selected.has(itemId)) continue;
      obligations.push(_make_raw({
        family: 'boundary',
        dimension,
        coverageItem: itemId,
        target,
        sourceRefs: _stable_source_refs('boundary:COLLECTION'),
        status: 'pending',
        question: '存在数据实体但缺少集合来源/容量声明，无法生成集合覆盖义务。',
      }));
    }
    return obligations;
  }

  for (const source of sources) {
    const field = source['field'];
    const target: Obj = { type: 'collection', id: pyStr(field), field };
    if (pyTruthy(source['requirement_ids'])) target['requirement_ids'] = [...source['requirement_ids']];
    const selected = new Set(itemsForTier(target).map((item) => item['id']));
    const maximum = source['max'];
    const baseStatus = source['pending'] ? 'pending' : 'uncovered';
    for (const itemId of _COLLECTION_ITEMS) {
      if (!selected.has(itemId)) continue;
      let status = baseStatus;
      let question: string | null = null;
      const expected: Obj = { boundary_field: field };
      if (itemId === 'empty') {
        expected['boundary_value'] = 0;
      } else if (itemId === 'single') {
        expected['boundary_value'] = 1;
      } else if (maximum !== null && maximum !== undefined) {
        expected['boundary_value'] = itemId === 'max' ? maximum : maximum + 1;
      } else {
        status = 'pending';
        question =
          `集合 ${field} 缺少 max_items/max_length 等容量声明，` +
          `无法推导 ${itemId} 的期望值。`;
      }
      if (baseStatus === 'pending') {
        question = _pending_question(pyStr(pyOr(source['id'], field)));
      }
      obligations.push(_make_raw({
        family: 'boundary',
        dimension,
        coverageItem: itemId,
        target,
        sourceRefs: pyOr(source['source_refs'], []),
        status,
        expectedValues: expected,
        question: status === 'pending' ? question : null,
      }));
    }
  }
  return obligations;
}

function _is_legacy_boundary(boundary: Obj): boolean {
  // 上游代理曾用 {kind, parameter, value} 表示阈值；这种未规范化形状不能
  // 逐条生成“缺少 field”的 pending，否则会把真正的 BVA 噪音化。
  if (!_has_any_key(boundary, ['kind'])) return false;
  if (
    _has_any_key(boundary, [
      'min', 'max', 'min_length', 'max_length',
      'minLength', 'maxLength', 'precision', 'length',
    ])
  ) {
    return false;
  }
  return _has_any_key(boundary, ['parameter', 'value']);
}

function _data_field_boundary(field: Obj): Obj | null {
  const min = _numeric(field['min']);
  const max = _numeric(field['max']);
  if (min === null || max === null || max <= min) return null;
  const boundary: Obj = { min, max };
  if ('inclusive_min' in field) boundary['inclusive_min'] = field['inclusive_min'];
  if ('inclusive_max' in field) boundary['inclusive_max'] = field['inclusive_max'];
  return boundary;
}

export function _generate_boundary(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const dimensionId = dimension['id'];
  if (!_BOUNDARY_DIMENSIONS.has(dimensionId)) return [];
  if (dimensionId === 'COLLECTION') return _generate_collection(artifacts, dimension, itemsForTier);
  const family = 'boundary';
  const obligations: Obj[] = [];
  for (const requirement of _eligible(_requirements(artifacts))) {
    const reqId = pyOr(requirement['id'], '');
    const sourceRefs = pyOr(requirement['source_refs'], []);
    const pendingSource = _is_pending(requirement);
    for (const boundary of _dicts(requirement['boundaries'])) {
      if (_is_legacy_boundary(boundary)) continue;
      if (dimensionId === 'LENGTH' && !_boundary_has_length(boundary)) continue;
      if (dimensionId === 'DECIMAL' && !_boundary_has_decimal(boundary)) continue;
      const field = pyOr(boundary['field'], boundary['name']);
      const target: Obj = { type: 'requirement', id: reqId };
      if (pyTruthy(field)) target['field'] = field;
      const available = itemsForTier(target);

      let selected: Obj[];
      let hasLower: boolean;
      let lower: any;
      let hasUpper: boolean;
      let upper: any;
      if (dimensionId === 'BVA') {
        selected = available.filter((item) => _BVA_ITEMS.includes(item['id']));
        [hasLower, lower] = _first_present(boundary, ['min', 'minimum']);
        [hasUpper, upper] = _first_present(boundary, ['max', 'maximum']);
      } else if (dimensionId === 'LENGTH') {
        selected = available.filter((item) => _LENGTH_ITEMS.includes(item['id']));
        [hasLower, lower] = _first_present(boundary, ['min_length', 'minLength']);
        [hasUpper, upper] = _first_present(boundary, ['max_length', 'maxLength']);
      } else {
        selected = available.filter((item) => _DECIMAL_ITEMS.includes(item['id']));
        [hasLower, lower] = _first_present(boundary, ['precision']);
        hasUpper = false;
        upper = null;
      }

      for (const item of selected) {
        const itemId = item['id'];
        let status = pendingSource ? 'pending' : 'uncovered';
        let expected: Obj = {};
        let question: string | null = null;

        const needsLower = ['min', 'min_inside', 'min_outside', 'min_length', 'precision'].includes(itemId);
        const needsUpper = ['max', 'max_inside', 'max_outside', 'max_length', 'max_length_plus_one'].includes(itemId);

        if (!pyTruthy(field)) {
          status = 'pending';
          question = '边界缺少 field，无法推导 boundary_field。';
        } else if (needsLower && !hasLower) {
          status = 'pending';
          question = `边界 ${field} 缺少 ${itemId} 所需的值，无法推导期望值。`;
          expected = { boundary_field: field };
        } else if (needsUpper && !hasUpper) {
          status = 'pending';
          question = `边界 ${field} 缺少 ${itemId} 所需的值，无法推导期望值。`;
          expected = { boundary_field: field };
        } else {
          try {
            let value: any;
            if (dimensionId === 'BVA') {
              value = _boundary_value(itemId, lower, upper, boundary, hasLower, hasUpper);
            } else if (itemId === 'max_length_plus_one') {
              value = _shift(upper, 1);
            } else if (itemId === 'max_length') {
              value = upper;
            } else if (itemId === 'min_length') {
              value = lower;
            } else {
              value = lower;
            }
            expected = { boundary_field: field, boundary_value: value };
          } catch (error) {
            if (!(error instanceof ValueError || error instanceof TypeError || error instanceof KeyError)) {
              throw error;
            }
            status = 'pending';
            expected = { boundary_field: field };
            question = `边界 ${field} 的值无法推导 ${itemId} 的期望值。`;
          }
        }

        if (pendingSource) question = _pending_question(reqId);

        obligations.push(_make_raw({
          family,
          dimension,
          coverageItem: itemId,
          target,
          sourceRefs,
          status,
          expectedValues: expected,
          question: status === 'pending' ? question : null,
        }));
      }
    }
  }

  if (dimensionId === 'BVA') {
    // 数据实体字段的 min/max 是结构化边界来源；评审员与数据模型都依赖它。
    const requirementBoundaryFields = new Set<string>();
    for (const requirement of _eligible(_requirements(artifacts))) {
      for (const boundary of _dicts(requirement['boundaries'])) {
        const field = pyOr(boundary['field'], boundary['name']);
        if (typeof field === 'string' && field) requirementBoundaryFields.add(field);
      }
    }
    for (const entry of _data_source_entries(artifacts)) {
      const entryName = pyStr(entry['name']);
      const baseStatus = _entry_pending(entry) ? 'pending' : 'uncovered';
      for (const field of _dicts(entry['fields'])) {
        const fieldName = pyOr(field['name'], field['field']);
        if (typeof fieldName !== 'string' || !fieldName) continue;
        if (requirementBoundaryFields.has(fieldName)) continue;
        const boundary = _data_field_boundary(field);
        if (boundary === null) continue;
        const target: Obj = {
          type: 'data_entity',
          id: entryName,
          entity: entryName,
          field: fieldName,
        };
        const requirementIds = _entry_requirement_ids(entry);
        if (requirementIds.length > 0) target['requirement_ids'] = requirementIds;
        const selected = itemsForTier(target).filter((item) => _BVA_ITEMS.includes(item['id']));
        for (const item of selected) {
          const itemId = item['id'];
          let status = baseStatus;
          let expected: Obj = { boundary_field: fieldName };
          let question: string | null = null;
          try {
            const value = _boundary_value(
              itemId,
              boundary['min'],
              boundary['max'],
              boundary,
              true,
              true,
            );
            expected = { boundary_field: fieldName, boundary_value: value };
          } catch (error) {
            if (!(error instanceof ValueError || error instanceof TypeError || error instanceof KeyError)) {
              throw error;
            }
            status = 'pending';
            question = `字段 ${fieldName} 的值无法推导 ${itemId} 的期望值。`;
          }
          if (baseStatus === 'pending') question = _pending_question(entryName);
          obligations.push(_make_raw({
            family,
            dimension,
            coverageItem: itemId,
            target,
            sourceRefs: pyOr(entry['source_refs'], []),
            status,
            expectedValues: expected,
            question: status === 'pending' ? question : null,
          }));
        }
      }
    }
  }

  return obligations;
}

// ---------------------------------------------------------------------------
// functional
// ---------------------------------------------------------------------------

export function _generate_functional_rule(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const obligations: Obj[] = [];
  for (const rule of _eligible(_rules(artifacts))) {
    const ruleId = pyOr(rule['id'], '');
    const target = { type: 'business_rule', id: ruleId, rule: ruleId };
    const itemIds = new Set(itemsForTier(target).map((item) => item['id']));
    if (!itemIds.has('business_rule')) continue;

    const conditions = rule['conditions'];
    const hasConditions = Array.isArray(conditions) && conditions.length > 0;
    const pendingSource = _is_pending(rule);
    let status: string;
    let question: string | null;
    if (hasConditions) {
      status = pendingSource ? 'pending' : 'uncovered';
      question = pendingSource
        ? `业务规则 ${ruleId} 状态为 pending_confirmation，请确认规则后再生成覆盖义务。`
        : null;
    } else {
      status = 'pending';
      question = `业务规则 ${ruleId} 缺少 conditions，无法生成业务规则覆盖义务。`;
    }

    obligations.push(_make_raw({
      family: 'functional',
      dimension,
      coverageItem: 'business_rule',
      target,
      sourceRefs: pyOr(rule['source_refs'], []),
      status,
      question,
    }));
  }
  return obligations;
}

export function _generate_functional(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const dimensionId = dimension['id'];
  if (dimensionId === 'RULE') return _generate_functional_rule(artifacts, dimension, itemsForTier);
  if (!['EP-VALID', 'EP-INVALID'].includes(dimensionId)) return [];
  const coverageItem = dimensionId === 'EP-VALID' ? 'valid_partition' : 'invalid_partition';
  const family = 'functional';
  const obligations: Obj[] = [];
  for (const requirement of _eligible(_requirements(artifacts))) {
    const reqId = pyOr(requirement['id'], '');
    const target = { type: 'requirement', id: reqId };
    const itemIds = new Set(itemsForTier(target).map((item) => item['id']));
    if (!itemIds.has(coverageItem)) continue;
    if (
      !(
        _has_any_key(requirement, ['inputs']) ||
        _has_any_key(requirement, ['boundaries']) ||
        _has_any_key(requirement, ['exceptions'])
      )
    ) {
      continue;
    }
    const pendingSource = _is_pending(requirement);
    obligations.push(_make_raw({
      family,
      dimension,
      coverageItem,
      target,
      sourceRefs: pyOr(requirement['source_refs'], []),
      status: pendingSource ? 'pending' : 'uncovered',
      question: pendingSource ? _pending_question(reqId) : null,
    }));
  }
  return obligations;
}

// ---------------------------------------------------------------------------
// exception
// ---------------------------------------------------------------------------

export const _EXCEPTION_KEYWORDS: Record<string, string[]> = {
  TIMEOUT: ['timeout', 'timed out', '超时'],
  RETRY: ['retry', '重试'],
  CANCEL: ['cancel', '取消'],
  CONCURRENCY: ['concurrent', 'race', 'lock', '并发', '竞争'],
  RESOURCE: ['resource', 'exhaust', 'memory', 'disk', '资源', '耗尽'],
  DEPENDENCY: ['dependency', 'third-party', 'down', '依赖', '第三方'],
  PARTIAL: ['partial', '部分'],
  RECOVERY: ['recover', 'restore', '恢复'],
  NETWORK: ['network', 'offline', 'disconnect', '断网', '网络'],
  RANGE: ['range', 'out of bound', '越界', '范围'],
  TYPE: ['type', '类型'],
  FORMAT: ['format', 'malformed', 'invalid format', '格式'],
  NULL: ['null', 'missing', 'empty', '空值', '缺失'],
};
export const _THRESHOLD_DIMENSIONS = new Set(['TIMEOUT', 'RETRY', 'RESOURCE']);

export function _classify_exception(text: string): string | null {
  const lowered = text.toLowerCase();
  for (const [dimensionId, keywords] of Object.entries(_EXCEPTION_KEYWORDS)) {
    if (keywords.some((keyword) => lowered.includes(keyword))) return dimensionId;
  }
  return null;
}

export function _exception_text(exception: any): string | null {
  if (typeof exception === 'string') return exception;
  if (isDict(exception)) {
    for (const key of ['description', 'text', 'message']) {
      if (typeof exception[key] === 'string' && exception[key]) return exception[key];
    }
  }
  return null;
}

export function _exception_policy_present(exception: any, dimensionId: string): boolean {
  if (!isDict(exception)) return false;
  if (dimensionId === 'TIMEOUT') {
    return exception['timeout_ms'] !== null && exception['timeout_ms'] !== undefined
      || exception['timeout'] !== null && exception['timeout'] !== undefined;
  }
  if (dimensionId === 'RETRY') {
    return exception['retry_count'] !== null && exception['retry_count'] !== undefined
      || exception['max_retries'] !== null && exception['max_retries'] !== undefined;
  }
  if (dimensionId === 'RESOURCE') {
    return exception['limit'] !== null && exception['limit'] !== undefined
      || exception['threshold'] !== null && exception['threshold'] !== undefined;
  }
  return false;
}

export function _threshold_question(text: string, dimensionId: string): string {
  const field = {
    TIMEOUT: '超时阈值',
    RETRY: '重试次数/退避策略',
    RESOURCE: '资源上限/阈值',
  }[dimensionId];
  return `异常 '${text}' 缺少${field}，请补充后再生成覆盖义务。`;
}

export function _exception_instances(
  artifacts: Obj,
  dimensionId: string,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const obligations: Obj[] = [];

  for (const requirement of _eligible(_requirements(artifacts))) {
    const reqId = pyOr(requirement['id'], '');
    const target = { type: 'requirement', id: reqId };
    const pendingSource = _is_pending(requirement);
    for (const exception of pyIter(pyOr(requirement['exceptions'], []))) {
      const text = _exception_text(exception);
      if (text === null) continue;
      if (looks_like_ambiguity(text)) continue;
      const classification = _classify_exception(text);
      let status: string;
      let question: string | null;
      if (classification === null) {
        if (dimensionId !== 'NULL') continue;
        status = 'pending';
        question = `异常 '${text}' 无法归类到具体异常类型，请补充结构化异常信息。`;
      } else if (classification !== dimensionId) {
        continue;
      } else if (_THRESHOLD_DIMENSIONS.has(dimensionId) && !_exception_policy_present(exception, dimensionId)) {
        status = 'pending';
        question = _threshold_question(text, dimensionId);
      } else {
        status = 'uncovered';
        question = null;
      }

      if (pendingSource) {
        status = 'pending';
        question = _pending_question(reqId);
      }
      if (status === 'pending' && !pyTruthy(question)) {
        question = `异常 '${text}' 信息不足，无法生成覆盖义务。`;
      }

      const selected = itemsForTier(target).filter((item) => item['id'] !== null && item['id'] !== undefined);
      for (const item of selected) {
        obligations.push(_make_raw({
          family: 'exception',
          dimension,
          coverageItem: item['id'],
          target: {
            type: 'requirement',
            id: reqId,
            requirement_ids: [reqId],
            exception: text,
          },
          sourceRefs: pyOr(requirement['source_refs'], []),
          status,
          question: status === 'pending' ? question : null,
        }));
      }
    }
  }

  for (const rule of _eligible(_rules(artifacts))) {
    const ruleId = pyOr(rule['id'], '');
    const target = { type: 'business_rule', id: ruleId };
    const pendingSource = _is_pending(rule);
    for (const exception of pyIter(pyOr(rule['exceptions'], []))) {
      const text = _exception_text(exception);
      if (text === null) continue;
      if (looks_like_ambiguity(text)) continue;
      const classification = _classify_exception(text);
      let status: string;
      let question: string | null;
      if (classification === null) {
        if (dimensionId !== 'NULL') continue;
        status = 'pending';
        question = `异常 '${text}' 无法归类到具体异常类型，请补充结构化异常信息。`;
      } else if (classification !== dimensionId) {
        continue;
      } else if (_THRESHOLD_DIMENSIONS.has(dimensionId) && !_exception_policy_present(exception, dimensionId)) {
        status = 'pending';
        question = _threshold_question(text, dimensionId);
      } else {
        status = 'uncovered';
        question = null;
      }

      if (pendingSource) {
        status = 'pending';
        question = `业务规则 ${ruleId} 状态为 pending_confirmation，请确认规则后再生成覆盖义务。`;
      }
      if (status === 'pending' && !pyTruthy(question)) {
        question = `异常 '${text}' 信息不足，无法生成覆盖义务。`;
      }

      const selected = itemsForTier(target).filter((item) => item['id'] !== null && item['id'] !== undefined);
      const ruleRequirementIds = _requirement_ids_of(rule);
      for (const item of selected) {
        const obligationTarget: Obj = {
          type: 'business_rule',
          id: ruleId,
          condition: 0,
          exception: text,
        };
        if (ruleRequirementIds.length > 0) {
          obligationTarget['requirement_ids'] = [...ruleRequirementIds];
        }
        obligations.push(_make_raw({
          family: 'exception',
          dimension,
          coverageItem: item['id'],
          target: obligationTarget,
          sourceRefs: pyOr(rule['source_refs'], []),
          status,
          question: status === 'pending' ? question : null,
        }));
      }
    }
  }
  return obligations;
}

export function _generate_exception(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  return _exception_instances(artifacts, pyStr(pyOr(dimension['id'], '')), dimension, itemsForTier);
}

// ---------------------------------------------------------------------------
// decision / state / permission
// ---------------------------------------------------------------------------

export const _MAX_DECISION_COMBINATIONS = 256;

export function _names(values: any): string[] {
  const result: string[] = [];
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value === 'string' && value) {
      result.push(value);
    } else if (isDict(value)) {
      const name = pyOr(
        pyOr(pyOr(value['id'], value['name']), value['type']),
        value['action'],
      );
      if (typeof name === 'string' && name) result.push(name);
    }
  }
  return result;
}

export function _item_selected(itemsForTier: (target: Obj) => Obj[], target: Obj, itemId: string): boolean {
  return itemsForTier(target).some((item) => item['id'] === itemId);
}

// -- state ------------------------------------------------------------------

export const _STATE_DIMENSION_ITEMS: Record<string, string> = {
  STATE: 'state',
  'TRANS-VALID': 'transition_valid',
  'TRANS-INVALID': 'transition_invalid',
  'TRANS-PAIR': 'transition_pair',
  GUARD: 'guard',
  'SIDE-EFFECT': 'side_effect',
  TERMINAL: 'terminal',
  'ROUND-TRIP': 'round_trip',
};

export function _state_sources(artifacts: Obj): Obj[] {
  const sources: Obj[] = [];
  for (const model of _eligible(_models(artifacts))) {
    if (model['type'] !== 'state_transition') continue;
    sources.push({
      id: pyStr(pyOr(model['id'], '')),
      states: model['states'],
      transitions: model['transitions'],
      source: model,
      requirement_ids: _requirement_ids_of(model),
      is_model: true,
    });
  }
  if (sources.length > 0) return sources;
  for (const requirement of _eligible(_requirements(artifacts))) {
    if (!_has_any_key(requirement, ['states'])) continue;
    sources.push({
      id: pyStr(pyOr(requirement['id'], '')),
      states: requirement['states'],
      transitions: requirement['transitions'],
      source: requirement,
      requirement_ids: _requirement_ids_of(requirement, { includeSelf: true }),
      is_model: false,
    });
  }
  return sources;
}

export function _state_label(source: Obj): string {
  return source['is_model'] ? `状态模型 ${source['id']}` : `需求 ${source['id']}`;
}

export function _first_text(value: Obj, keys: readonly string[]): string | null {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate) return candidate;
  }
  return null;
}

export function _generate_state(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const dimensionId = dimension['id'];
  const itemId = _STATE_DIMENSION_ITEMS[dimensionId];
  if (itemId === undefined) return [];
  const family = 'state';
  const obligations: Obj[] = [];

  for (const source of _state_sources(artifacts)) {
    const sourceModel = source['source'];
    const sourceId = source['id'];
    const label = _state_label(source);
    const pendingSource = _is_pending(sourceModel);
    const sourceRefs = pyOr(sourceModel['source_refs'], []);
    const baseTarget: Obj = { type: 'state', id: sourceId };
    if (pyTruthy(source['requirement_ids'])) baseTarget['requirement_ids'] = [...source['requirement_ids']];
    if (!_item_selected(itemsForTier, baseTarget, itemId)) continue;

    const declared = _names(source['states']);
    const transitions = _dicts(source['transitions']);
    const valid: Obj[] = [];
    const malformed: Obj[] = [];
    transitions.forEach((transition, index) => {
      const fromState = _first_text(transition, ['from_state', 'from']);
      const event = _first_text(transition, ['event']);
      const toState = _first_text(transition, ['to_state', 'to']);
      if (fromState === null || event === null || toState === null) {
        malformed.push({ index, transition });
        return;
      }
      valid.push({ index, transition, from: fromState, event, to: toState });
    });
    const states = sortedStrings(new Set([
      ...declared,
      ...valid.map((item) => item['from']),
      ...valid.map((item) => item['to']),
    ]));
    const baseStatus = pendingSource ? 'pending' : 'uncovered';
    const pendingQuestion = pendingSource ? _pending_question(sourceId) : null;

    const add = (
      target: Obj,
      expected: Obj,
      options: { status?: string; question?: string | null } = {},
    ): void => {
      let status = options.status ?? baseStatus;
      let question = options.question ?? null;
      if (status === 'pending') {
        question = question || pendingQuestion || `${label} 来源信息不足，无法生成覆盖义务。`;
      }
      obligations.push(_make_raw({
        family,
        dimension,
        coverageItem: itemId,
        target,
        sourceRefs,
        status,
        expectedValues: expected,
        question,
      }));
    };

    if (dimensionId === 'STATE') {
      if (states.length === 0) {
        add(baseTarget, {}, { status: 'pending', question: `${label} 缺少 states，无法生成状态覆盖义务。` });
        continue;
      }
      for (const state of states) {
        add({ ...baseTarget, state }, { to_state: state });
      }
      continue;
    }

    if (transitions.length === 0) {
      add(baseTarget, {}, {
        status: 'pending',
        question: `${label} 有 states 但缺少 transitions，无法生成 ${itemId} 覆盖义务。`,
      });
      continue;
    }

    if (valid.length === 0) {
      add(baseTarget, {}, {
        status: 'pending',
        question: `${label} 的 transitions 缺少 from_state/event/to_state，无法推导 ${itemId}。`,
      });
      continue;
    }

    if (dimensionId === 'TRANS-VALID') {
      for (const item of valid) {
        const transition = item['transition'];
        const transitionPending = _is_pending(transition);
        add(
          { ...baseTarget, from: item['from'], to: item['to'], event: item['event'] },
          { from_state: item['from'], event: item['event'], to_state: item['to'] },
          {
            status: transitionPending ? 'pending' : undefined,
            question: transitionPending
              ? `迁移 ${item['from']} -${item['event']}-> ${item['to']} 状态为 pending_confirmation，请确认后再生成覆盖义务。`
              : null,
          },
        );
      }
      for (const malformedItem of malformed) {
        const transition = malformedItem['transition'];
        add(
          { ...baseTarget, transition: pyOr(transition['id'], malformedItem['index']) },
          {},
          { status: 'pending', question: `${label} 的迁移缺少 from_state/event/to_state。` },
        );
      }
      continue;
    }

    if (dimensionId === 'TRANS-INVALID') {
      const validPairs = new Set(valid.map((item) => `${item['from']}\u0000${item['event']}`));
      const events = sortedStrings(new Set(valid.map((item) => item['event'])));
      for (const state of states) {
        for (const event of events) {
          if (validPairs.has(`${state}\u0000${event}`)) continue;
          add(
            { ...baseTarget, from: state, to: null, event },
            { from_state: state, event, to_state: null },
          );
        }
      }
      continue;
    }

    if (dimensionId === 'TRANS-PAIR') {
      const pairs: [string, string][] = [];
      const seen = new Set<string>();
      for (const item of valid) {
        const key = `${item['from']}\u0000${item['to']}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push([item['from'], item['to']]);
      }
      pairs.sort((left, right) => compareStrings(left[0], right[0]) || compareStrings(left[1], right[1]));
      for (const [fromState, toState] of pairs) {
        add(
          { ...baseTarget, from: fromState, to: toState, pair: true },
          { from_state: fromState, to_state: toState },
        );
      }
      continue;
    }

    if (dimensionId === 'GUARD') {
      for (const item of valid) {
        const transition = item['transition'];
        if (!_has_any_key(transition, ['guard', 'guards'])) continue;
        const guards = transition['guards'];
        const guard = Array.isArray(guards) && guards.length > 0 ? guards : transition['guard'];
        const transitionPending = _is_pending(transition);
        add(
          {
            ...baseTarget,
            from: item['from'],
            to: item['to'],
            event: item['event'],
            transition: pyOr(transition['id'], item['index']),
          },
          { from_state: item['from'], event: item['event'], to_state: item['to'], guard },
          {
            status: transitionPending ? 'pending' : undefined,
            question: transitionPending
              ? `迁移 ${item['from']} -${item['event']}-> ${item['to']} 状态为 pending_confirmation，请确认后再生成覆盖义务。`
              : null,
          },
        );
      }
      continue;
    }

    if (dimensionId === 'SIDE-EFFECT') {
      for (const item of valid) {
        const transition = item['transition'];
        const sideEffects = transition['side_effects'];
        if (!(Array.isArray(sideEffects) && sideEffects.length > 0)) continue;
        const transitionPending = _is_pending(transition);
        add(
          {
            ...baseTarget,
            from: item['from'],
            to: item['to'],
            event: item['event'],
            transition: pyOr(transition['id'], item['index']),
          },
          {
            from_state: item['from'],
            event: item['event'],
            expected_effect: sideEffects,
          },
          {
            status: transitionPending ? 'pending' : undefined,
            question: transitionPending
              ? `迁移 ${item['from']} -${item['event']}-> ${item['to']} 状态为 pending_confirmation，请确认后再生成覆盖义务。`
              : null,
          },
        );
      }
      continue;
    }

    if (dimensionId === 'TERMINAL') {
      const outgoing = new Set(valid.map((item) => item['from']));
      for (const state of states) {
        if (outgoing.has(state)) continue;
        add({ ...baseTarget, state }, { expected_state: state });
      }
      continue;
    }

    if (dimensionId === 'ROUND-TRIP') {
      const adjacency: Record<string, Set<string>> = {};
      for (const item of valid) {
        if (!(item['from'] in adjacency)) adjacency[item['from']] = new Set();
        adjacency[item['from']].add(item['to']);
      }

      const canReturn = (start: string): boolean => {
        const stack = [...(adjacency[start] ?? new Set<string>())];
        const seen = new Set<string>();
        while (stack.length > 0) {
          const current = stack.pop() as string;
          if (current === start) return true;
          if (seen.has(current)) continue;
          seen.add(current);
          stack.push(...(adjacency[current] ?? new Set<string>()));
        }
        return false;
      };

      for (const state of states) {
        if (!canReturn(state)) continue;
        add(
          { ...baseTarget, from: state, to: state, round_trip: true },
          { from_state: state, to_state: state },
        );
      }
      continue;
    }
  }

  return obligations;
}

// -- decision ---------------------------------------------------------------

export const _DECISION_DIMENSION_ITEMS: Record<string, string> = {
  RULE: 'rule',
  ACTION: 'action',
  IMPOSSIBLE: 'impossible',
  CONFLICT: 'conflict',
};

export function _decision_models(artifacts: Obj): Obj[] {
  return _eligible(_models(artifacts)).filter((model) => model['type'] === 'decision_table');
}

export function _canonical_dict(value: Obj): string {
  return pyJsonDumps(value, { defaultStr: true });
}

export function _rule_covers(
  rule: Obj,
  vector: Obj,
  declaredNames?: Set<string>,
): boolean {
  const when = rule['when'];
  if (!isDict(when) || Object.keys(when).length === 0) return false;
  const entries = Object.entries(when).filter(
    ([key]) => declaredNames === undefined || declaredNames.has(key),
  );
  // 只带 refinement/annotation 键（如 failure_after、extra）的规则不覆盖基础组合。
  if (entries.length === 0) return false;
  return entries.every(
    ([key, value]) =>
      Object.prototype.hasOwnProperty.call(vector, key) &&
      (value === '*' || pyEqual(vector[key], value)),
  );
}

export function _normalize_decision_rules(rules: Obj[], conditions: Obj[]): Obj[] {
  // 决策表可能用条件 id（C1）做 when 的键，而组合向量用 name（account_exists）。
  // 在生成/覆盖判断前统一成 name，避免所有组合都被误判为不可达。
  const nameById = new Map<string, string>();
  for (const condition of conditions) {
    const id = condition['id'];
    const name = condition['name'];
    if (typeof id === 'string' && id && typeof name === 'string' && name && id !== name) {
      nameById.set(id, name);
    }
  }
  if (nameById.size === 0) return rules;
  return rules.map((rule) => {
    const when = rule['when'];
    if (!isDict(when)) return rule;
    const mapped: Obj = {};
    let changed = false;
    for (const [key, value] of Object.entries(when)) {
      const name = nameById.get(key) ?? key;
      if (name !== key) changed = true;
      mapped[name] = value;
    }
    return changed ? { ...rule, when: mapped } : rule;
  });
}

export function _decision_combination_excluded(model: Obj, vector: Obj): boolean {
  for (const constraint of _dicts(model['constraints'])) {
    const pattern = pyOr(
      pyOr(constraint['when'], constraint['invalid']),
      constraint['unreachable'],
    );
    if (!isDict(pattern) || Object.keys(pattern).length === 0) continue;
    const matches = Object.entries(pattern).every(
      ([key, value]) =>
        Object.prototype.hasOwnProperty.call(vector, key) &&
        (value === '*' || pyEqual(vector[key], value)),
    );
    if (matches) return true;
  }
  return false;
}

export const _NON_ACTION_NAMES = new Set([
  'undefined', 'null', 'none', 'n/a', 'na', 'pending', '',
]);

export function _action_names(values: any): string[] {
  return _names(values).filter(
    (name) => !_NON_ACTION_NAMES.has(name.trim().toLowerCase()),
  );
}

export function _rule_actions(rule: Obj): string[] {
  const actions = rule['actions'];
  if (typeof actions === 'string') {
    return actions && !_NON_ACTION_NAMES.has(actions.trim().toLowerCase())
      ? [actions]
      : [];
  }
  // 决策模型的 actions 既可能是字符串，也可能是 {type, http_status, ...} 对象。
  return _action_names(actions);
}

function product(lists: any[][]): any[][] {
  let result: any[][] = [[]];
  for (const list of lists) {
    const next: any[][] = [];
    for (const prefix of result) {
      for (const value of list) next.push([...prefix, value]);
    }
    result = next;
  }
  return result;
}

export function _generate_decision(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const dimensionId = dimension['id'];
  const itemId = _DECISION_DIMENSION_ITEMS[dimensionId];
  if (itemId === undefined) return [];
  const family = 'decision';
  const obligations: Obj[] = [];

  const models = _decision_models(artifacts);
  if (models.length === 0) {
    for (const rule of _eligible(_rules(artifacts))) {
      if (!_has_any_key(rule, ['conditions'])) continue;
      const ruleId = pyStr(pyOr(rule['id'], ''));
      const target: Obj = { type: 'decision', id: ruleId, rule: ruleId };
      const requirementIds = _requirement_ids_of(rule);
      if (requirementIds.length > 0) target['requirement_ids'] = requirementIds;
      if (!_item_selected(itemsForTier, target, itemId)) continue;
      const question = _is_pending(rule)
        ? `业务规则 ${ruleId} 状态为 pending_confirmation，请确认规则后再生成覆盖义务。`
        : `业务规则 ${ruleId} 缺少结构化 decision_table 模型，无法生成决策覆盖义务。`;
      obligations.push(_make_raw({
        family,
        dimension,
        coverageItem: itemId,
        target,
        sourceRefs: pyOr(rule['source_refs'], []),
        status: 'pending',
        question,
      }));
    }
    return obligations;
  }

  for (const model of models) {
    const modelId = pyStr(pyOr(model['id'], ''));
    const baseTarget: Obj = { type: 'decision', id: modelId };
    let requirementIds = _requirement_ids_of(model);
    if (requirementIds.length === 0) {
      for (const rule of _rules(artifacts)) {
        if (rule['id'] === modelId) {
          requirementIds = _requirement_ids_of(rule);
          break;
        }
      }
    }
    if (requirementIds.length > 0) baseTarget['requirement_ids'] = requirementIds;
    if (!_item_selected(itemsForTier, baseTarget, itemId)) continue;
    const pendingSource = _is_pending(model);
    const sourceRefs = pyOr(model['source_refs'], []);
    const conditions = _dicts(model['conditions']);
    const rules = _normalize_decision_rules(
      _eligible(_dicts(pyOr(model['rules'], model['decisions']))),
      conditions,
    );
    const baseStatus = pendingSource ? 'pending' : 'uncovered';
    const pendingQuestion = pendingSource ? _pending_question(modelId) : null;

    const add = (
      target: Obj,
      expected: Obj,
      options: { status?: string; question?: string | null } = {},
    ): void => {
      let status = options.status ?? baseStatus;
      let question = options.question ?? null;
      if (status === 'pending') {
        question = question || pendingQuestion || `决策模型 ${modelId} 来源信息不足，无法生成覆盖义务。`;
      }
      obligations.push(_make_raw({
        family,
        dimension,
        coverageItem: itemId,
        target,
        sourceRefs,
        status,
        expectedValues: expected,
        question,
      }));
    };

    if (dimensionId === 'RULE') {
      if (rules.length === 0) {
        add(baseTarget, {}, {
          status: 'pending',
          question: `决策模型 ${modelId} 缺少 rules，无法生成规则覆盖义务。`,
        });
        continue;
      }
      rules.forEach((rule, index) => {
        const ruleId = pyStr(pyOr(rule['id'], `#${index}`));
        const target = { ...baseTarget, rule: ruleId };
        const when = rule['when'];
        const actions = _rule_actions(rule);
        let status: string | null = null;
        let question: string | null = null;
        if (pendingSource) {
          status = 'pending';
          question = pendingQuestion;
        } else if (_is_pending(rule)) {
          status = 'pending';
          question = `决策规则 ${ruleId} 状态为 pending_confirmation，请确认规则后再生成覆盖义务。`;
        } else if (!isDict(when) || Object.keys(when).length === 0) {
          status = 'pending';
          question = `决策规则 ${ruleId} 缺少 when 条件向量，无法推导期望动作。`;
        } else if (actions.length === 0) {
          status = 'pending';
          question = `决策规则 ${ruleId} 缺少 actions，无法推导期望动作。`;
        }
        const expected: Obj = { rule_id: ruleId };
        if (isDict(when) && Object.keys(when).length > 0) expected['condition_values'] = when;
        if (actions.length > 0) {
          expected['expected_action'] = actions.length === 1 ? actions[0] : actions;
        }
        add(target, expected, { status: status ?? undefined, question });
      });
      continue;
    }

    if (dimensionId === 'ACTION') {
      const actionSet = new Set(_action_names(model['actions']));
      for (const rule of rules) {
        for (const action of _rule_actions(rule)) actionSet.add(action);
      }
      const actions = sortedStrings(actionSet);
      if (actions.length === 0) {
        add(baseTarget, {}, {
          status: 'pending',
          question: `决策模型 ${modelId} 缺少 actions，无法生成动作覆盖义务。`,
        });
        continue;
      }
      for (const action of actions) {
        add(
          { ...baseTarget, action },
          { action, expected_action: action },
        );
      }
      continue;
    }

    if (dimensionId === 'IMPOSSIBLE') {
      if (conditions.length === 0 || rules.length === 0) {
        add(baseTarget, {}, {
          status: 'pending',
          question: `决策模型 ${modelId} 缺少 conditions 或 rules，无法推导不可达组合。`,
        });
        continue;
      }
      if (rules.some((rule) => !isDict(rule['when']) || Object.keys(rule['when']).length === 0)) {
        add(baseTarget, {}, {
          status: 'pending',
          question: `决策模型 ${modelId} 的 rules 缺少 when 条件向量，无法推导不可达组合。`,
        });
        continue;
      }
      const names: string[] = [];
      const valueLists: any[][] = [];
      let invalid = false;
      for (const condition of conditions) {
        const name = condition['name'];
        // 规范形状用 values；测试建模器也可能用 domain 表示取值域。
        const values = pyOr(condition['values'], condition['domain']);
        if (typeof name !== 'string' || !name || !Array.isArray(values) || values.length === 0) {
          invalid = true;
          break;
        }
        names.push(name);
        valueLists.push(values);
      }
      if (invalid) {
        add(baseTarget, {}, {
          status: 'pending',
          question: `决策模型 ${modelId} 的 conditions 缺少 name/values，无法推导不可达组合。`,
        });
        continue;
      }
      const total = valueLists.reduce((acc, values) => acc * values.length, 1);
      if (total > _MAX_DECISION_COMBINATIONS) {
        add(baseTarget, {}, {
          status: 'pending',
          question:
            `决策模型 ${modelId} 的条件组合数 ${total} 超过上限 ` +
            `${_MAX_DECISION_COMBINATIONS}，请拆分决策表。`,
        });
        continue;
      }
      const declaredNames = new Set(names);
      for (const combination of product(valueLists)) {
        const vector: Obj = {};
        names.forEach((name, index) => {
          vector[name] = combination[index];
        });
        if (_decision_combination_excluded(model, vector)) continue;
        if (rules.some((rule) => _rule_covers(rule, vector, declaredNames))) continue;
        add(
          { ...baseTarget, combination: _canonical_dict(vector) },
          { condition_values: vector },
        );
      }
      continue;
    }

    if (dimensionId === 'CONFLICT') {
      if (rules.length === 0) {
        add(baseTarget, {}, {
          status: 'pending',
          question: `决策模型 ${modelId} 缺少 rules，无法检测规则冲突。`,
        });
        continue;
      }
      const groups: Record<string, Obj> = {};
      rules.forEach((rule, index) => {
        const when = rule['when'];
        if (!isDict(when) || Object.keys(when).length === 0) return;
        const key = _canonical_dict(when);
        if (!(key in groups)) groups[key] = { when, rule_ids: [] };
        groups[key]['rule_ids'].push(pyStr(pyOr(rule['id'], `#${index}`)));
      });
      if (Object.keys(groups).length === 0) {
        add(baseTarget, {}, {
          status: 'pending',
          question: `决策模型 ${modelId} 的 rules 缺少 when 条件向量，无法检测规则冲突。`,
        });
        continue;
      }
      for (const group of Object.values(groups)) {
        if (group['rule_ids'].length < 2) continue;
        add(
          { ...baseTarget, combination: _canonical_dict(group['when']) },
          { condition_values: group['when'], rule_ids: group['rule_ids'] },
        );
      }
      continue;
    }
  }

  return obligations;
}

// -- permission -------------------------------------------------------------

export const _PERMISSION_DIMENSION_ITEMS: Record<string, string[]> = {
  ALLOW: ['allow'],
  DENY: ['deny'],
  OWNERSHIP: ['allow_owner', 'deny_other'],
  ESCALATION: ['escalation'],
  UNAUTHENTICATED: ['unauthenticated'],
  'CROSS-TENANT': ['cross_tenant'],
};

export const _UNAUTHENTICATED_ROLES = new Set(['anonymous', 'unauthenticated', 'guest']);
export const _CROSS_TENANT_MARKERS = new Set(['cross_tenant', 'cross-tenant']);

export function _permission_sources(artifacts: Obj): Obj[] {
  const sources: Obj[] = [];
  for (const model of _eligible(_models(artifacts))) {
    if (model['type'] !== 'role_permission') continue;
    sources.push({
      id: pyStr(pyOr(model['id'], '')),
      roles: model['roles'],
      permissions: model['permissions'],
      source: model,
      requirement_ids: _requirement_ids_of(model),
      is_model: true,
    });
  }
  if (sources.length > 0) return sources;
  for (const requirement of _eligible(_requirements(artifacts))) {
    if (!_has_any_key(requirement, ['roles'])) continue;
    sources.push({
      id: pyStr(pyOr(requirement['id'], '')),
      roles: requirement['roles'],
      permissions: requirement['permissions'],
      source: requirement,
      requirement_ids: _requirement_ids_of(requirement, { includeSelf: true }),
      is_model: false,
    });
  }
  return sources;
}

export function _permission_role(entry: Obj): string | null {
  let role = entry['role'];
  if (isDict(role)) role = pyOr(role['name'], role['id']);
  return typeof role === 'string' && role ? role : null;
}

export function _permission_owner(entry: Obj): string {
  const raw = pyOr(pyOr(entry['ownership'], entry['owner']), 'owner');
  const value = pyStr(raw).trim().toLowerCase();
  const aliases: Record<string, string> = {
    own: 'owner',
    self: 'owner',
    mine: 'owner',
    others: 'other',
    someone_else: 'other',
  };
  return aliases[value] ?? (value || 'owner');
}

export function _permission_effect(entry: Obj): string {
  return entry['effect'] === 'allow' ? 'allow' : 'deny';
}

export function _generate_permission(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const dimensionId = dimension['id'];
  const itemIds = _PERMISSION_DIMENSION_ITEMS[dimensionId];
  if (itemIds === undefined) return [];
  const family = 'permission';
  const obligations: Obj[] = [];

  for (const source of _permission_sources(artifacts)) {
    const sourceModel = source['source'];
    const sourceId = source['id'];
    const pendingSource = _is_pending(sourceModel);
    const sourceRefs = pyOr(sourceModel['source_refs'], []);
    const baseTarget: Obj = { type: 'permission', id: sourceId };
    if (pyTruthy(source['requirement_ids'])) baseTarget['requirement_ids'] = [...source['requirement_ids']];
    const selected = new Set(itemsForTier(baseTarget).map((item) => item['id']));
    let intersects = false;
    for (const itemId of itemIds) {
      if (selected.has(itemId)) {
        intersects = true;
        break;
      }
    }
    if (!intersects) continue;

    const permissions = _eligible(_dicts(source['permissions']))
      .filter((entry) => _permission_role(entry) !== null);
    const roles = sortedStrings(new Set([
      ..._names(source['roles']),
      ...permissions.map((entry) => _permission_role(entry) as string).filter(Boolean),
    ]));
    const baseStatus = pendingSource ? 'pending' : 'uncovered';
    const pendingQuestion = pendingSource ? _pending_question(sourceId) : null;

    const add = (
      target: Obj,
      expected: Obj,
      coverageItem: string,
      options: { status?: string; question?: string | null } = {},
    ): void => {
      if (!selected.has(coverageItem)) return;
      let status = options.status ?? baseStatus;
      let question = options.question ?? null;
      if (status === 'pending') {
        question = question || pendingQuestion || `权限模型 ${sourceId} 来源信息不足，无法生成覆盖义务。`;
      }
      obligations.push(_make_raw({
        family,
        dimension,
        coverageItem,
        target,
        sourceRefs,
        status,
        expectedValues: expected,
        question,
      }));
    };

    if (roles.length === 0 && permissions.length === 0) {
      for (const itemId of itemIds) {
        add(baseTarget, {}, itemId, {
          status: 'pending',
          question: `权限模型 ${sourceId} 缺少 roles/permissions，无法生成权限覆盖义务。`,
        });
      }
      continue;
    }

    const actionSet = new Set(_names(sourceModel['actions']));
    for (const entry of permissions) {
      const action = entry['action'];
      if (typeof action === 'string' && action) actionSet.add(action);
    }
    const actionList = sortedStrings(actionSet);
    const actions = actionList.length > 0 ? actionList : ['*'];

    const emit = (
      role: string,
      action: string,
      owner: string,
      effect: string,
      options: { status?: string; question?: string | null } = {},
    ): void => {
      const expected = {
        role,
        action,
        owner,
        expected_result: effect,
      };
      const target = {
        ...baseTarget,
        role,
        action,
        owner,
      };
      if (effect === 'allow') {
        add(target, expected, 'allow', options);
      } else {
        add(target, expected, 'deny', options);
      }
      if (owner === 'other' && effect === 'deny') {
        add(target, expected, 'deny_other', options);
      } else if (owner === 'owner' && effect === 'allow') {
        add(target, expected, 'allow_owner', options);
      }
    };

    // 只为显式声明的 (role, action, owner) 生成权限义务，避免
    // ownership: "own" 派生幽灵的 other/deny 组合。
    const declaredRoles = new Set<string>();
    for (const entry of permissions) {
      const role = _permission_role(entry);
      if (role === null) continue;
      declaredRoles.add(role);
      const action = typeof entry['action'] === 'string' && entry['action'] ? entry['action'] : '*';
      const owner = _permission_owner(entry);
      const effect = _permission_effect(entry);
      let entryStatus: string | undefined;
      let entryQuestion: string | null = null;
      if (_is_pending(entry)) {
        entryStatus = 'pending';
        entryQuestion =
          `权限条目 ${role}/${action}/${owner} 状态为 ` +
          'pending_confirmation，请确认后再生成覆盖义务。';
      }
      emit(role, action, owner, effect, { status: entryStatus, question: entryQuestion });
    }

    for (const role of roles.length > 0 ? roles : ['*']) {
      if (declaredRoles.has(role)) continue;
      emit(role, '*', 'owner', 'deny');
    }

    if (selected.has('escalation')) {
      const escalationRoles = new Set<string>();
      const declaration = pyOr(sourceModel['escalations'], sourceModel['escalation']);
      if (isDict(declaration)) {
        for (const role of _names(declaration['roles'])) escalationRoles.add(role);
        if (declaration['enabled'] === true) {
          for (const role of roles) escalationRoles.add(role);
        }
      } else if (Array.isArray(declaration)) {
        for (const role of _names(declaration)) escalationRoles.add(role);
      } else if (declaration === true) {
        for (const role of roles) escalationRoles.add(role);
      }
      for (const entry of permissions) {
        if (entry['escalation'] === true || ['escalate', 'escalation'].includes(entry['effect'])) {
          const role = _permission_role(entry);
          if (role) escalationRoles.add(role);
        }
      }
      if (escalationRoles.size === 0) {
        add(baseTarget, {}, 'escalation', {
          status: 'pending',
          question: `权限模型 ${sourceId} 缺少提权规则/角色，无法生成提权覆盖义务。`,
        });
      } else {
        for (const role of sortedStrings(escalationRoles)) {
          add(
            { ...baseTarget, role, action: '*', owner: '*' },
            { role, action: '*', owner: '*', expected_result: 'allow' },
            'escalation',
          );
        }
      }
    }

    if (selected.has('unauthenticated')) {
      const unauthenticatedRoles = sortedStrings(new Set(
        permissions
          .map((entry) => _permission_role(entry))
          .filter((role): role is string => role !== null && _UNAUTHENTICATED_ROLES.has(role.toLowerCase())),
      ));
      const declared = sourceModel['unauthenticated'] === true;
      if (unauthenticatedRoles.length === 0 && !declared) {
        add(baseTarget, {}, 'unauthenticated', {
          status: 'pending',
          question: `权限模型 ${sourceId} 缺少未认证访问声明，无法生成未认证覆盖义务。`,
        });
      } else {
        for (const role of unauthenticatedRoles.length > 0 ? unauthenticatedRoles : ['unauthenticated']) {
          add(
            { ...baseTarget, role, action: '*', owner: '*' },
            { role, action: '*', owner: '*', expected_result: 'deny' },
            'unauthenticated',
          );
        }
      }
    }

    if (selected.has('cross_tenant')) {
      const crossTenantRoles = new Set<string>();
      for (const entry of permissions) {
        const marker = pyOr(pyOr(entry['ownership'], entry['scope']), entry['tenant']);
        if (typeof marker === 'string' && _CROSS_TENANT_MARKERS.has(marker)) {
          const role = _permission_role(entry);
          if (role) crossTenantRoles.add(role);
        }
      }
      const declared = pyTruthy(pyOr(sourceModel['cross_tenant'], sourceModel['tenants']));
      if (crossTenantRoles.size === 0 && !declared) {
        add(baseTarget, {}, 'cross_tenant', {
          status: 'pending',
          question: `权限模型 ${sourceId} 缺少跨租户访问声明，无法生成跨租户覆盖义务。`,
        });
      } else {
        let chosen = sortedStrings(crossTenantRoles);
        if (chosen.length === 0) chosen = [...roles];
        if (chosen.length === 0) chosen = ['*'];
        for (const role of chosen) {
          add(
            { ...baseTarget, role, action: '*', owner: '*' },
            { role, action: '*', owner: '*', expected_result: 'deny' },
            'cross_tenant',
          );
        }
      }
    }
  }
  return obligations;
}

// ---------------------------------------------------------------------------
// data
// ---------------------------------------------------------------------------

export const _CRUD_ITEMS = ['create', 'read', 'update', 'delete'];
export const _DATA_CONSTRAINT_ITEMS = ['required', 'unique', 'referential', 'consistency'];
export const _DATA_CONSTRAINT_ALIASES: Record<string, string> = {
  required: 'required',
  not_null: 'required',
  notnull: 'required',
  non_null: 'required',
  mandatory: 'required',
  unique: 'unique',
  uniqueness: 'unique',
  referential: 'referential',
  reference: 'referential',
  foreign_key: 'referential',
  fk: 'referential',
  consistency: 'consistency',
  invariant: 'consistency',
  balance: 'consistency',
  check: 'consistency',
};
export const _DATA_MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
export const _DATA_MUTATION_KEYWORDS = [
  'create', 'add', 'insert', 'update', 'modify', 'edit', 'delete',
  'remove', 'cancel', 'pay', 'refund', 'submit', 'approve', 'reject',
  'transfer', 'settle', 'publish', 'archive',
];
export const _DATA_SIGNAL_KEYS: Record<string, string[]> = {
  MIGRATION: ['migrations', 'migration', 'schema_version', 'schema_versions'],
  RETENTION: ['retention', 'retention_days', 'retention_policy', 'ttl'],
  'SOFT-DELETE': ['soft_delete', 'soft-delete', 'deleted_at', 'is_deleted'],
  AUDIT: ['audit', 'audit_fields', 'audited', 'created_by', 'updated_by'],
};
export const _DATA_LIFECYCLE_ITEMS: Record<string, string> = {
  IDEMPOTENCY: 'idempotency',
  TRANSACTION: 'transaction',
  ROLLBACK: 'rollback',
  MIGRATION: 'migration',
  RETENTION: 'retention',
  'SOFT-DELETE': 'soft_delete',
  AUDIT: 'audit',
};

export function _constraint_type(constraint: any): string | null {
  let raw: any;
  if (typeof constraint === 'string') {
    raw = constraint;
  } else if (isDict(constraint)) {
    raw = pyOr(pyOr(constraint['type'], constraint['constraint']), constraint['kind']);
    if (
      (raw === null || raw === undefined || !String(raw).trim()) &&
      (constraint['field'] !== null && constraint['field'] !== undefined ||
        constraint['field_name'] !== null && constraint['field_name'] !== undefined)
    ) {
      const rule = pyOr(constraint['rule'], constraint['description']);
      // 模型级字段约束常写成不变量文本（如“值域 0..5”）；按 consistency 处理。
      if (typeof rule === 'string' && rule.trim()) raw = 'consistency';
    }
  } else {
    return null;
  }
  if (typeof raw !== 'string' || !raw.trim()) return null;
  return raw.trim().toLowerCase();
}

export function _normalize_constraint(raw: string): string {
  const key = raw.replace(/-/g, '_').replace(/ /g, '_');
  return _DATA_CONSTRAINT_ALIASES[key] ?? key;
}

export function _data_source_entries(artifacts: Obj): Obj[] {
  const entries: Obj[] = [];
  const byName = new Map<string, Obj>();

  const addEntry = (
    name: string,
    entity: Obj,
    source: Obj,
    sourceRefs: any,
    isModel: boolean,
    operations: any,
  ): Obj => {
    const existing = byName.get(name);
    if (existing !== undefined) {
      existing['constraints'].push(..._dicts(entity['constraints']));
      if (existing['fields'].length === 0 && Array.isArray(entity['fields'])) {
        existing['fields'] = entity['fields'];
      }
      if (!pyTruthy(existing['operations']) && pyTruthy(operations)) {
        existing['operations'] = operations;
      }
      if (!listContains(existing['requirements'], source)) {
        existing['requirements'].push(source);
      }
      return existing;
    }
    const entry: Obj = {
      name,
      entity,
      fields: Array.isArray(entity['fields']) ? entity['fields'] : [],
      constraints: _dicts(entity['constraints']),
      operations,
      source,
      source_refs: pyOr(sourceRefs, []),
      is_model: isModel,
      requirements: [source],
    };
    entries.push(entry);
    byName.set(name, entry);
    return entry;
  };

  for (const model of _eligible(_models(artifacts))) {
    if (model['type'] !== 'data_relation') continue;
    let entities = _dicts(model['entities']);
    if (entities.length === 0) {
      const single = model['entity'];
      if (isDict(single)) {
        entities = [single];
      } else if (typeof single === 'string') {
        entities = [{ name: single }];
      } else if (typeof model['name'] === 'string') {
        entities = [{ name: model['name'] }];
      }
    }
    entities.forEach((entity, index) => {
      const name = pyStr(pyOr(pyOr(pyOr(entity['name'], entity['id']), model['name']), `entity-${index}`));
      addEntry(
        name,
        entity,
        model,
        pyOr(entity['source_refs'], pyOr(model['source_refs'], [])),
        true,
        pyOr(entity['operations'], model['operations']),
      );
    });
    // 模型级 constraints 是 data_relation 的规范位置；按 entity 或 field 归到具体实体。
    for (const constraint of _dicts(model['constraints'])) {
      const explicitEntity = pyOr(
        pyOr(constraint['entity'], constraint['entity_name']),
        constraint['table'],
      );
      let target = typeof explicitEntity === 'string' && explicitEntity
        ? byName.get(explicitEntity)
        : undefined;
      if (target === undefined) {
        const field = pyOr(constraint['field'], constraint['field_name']);
        if (typeof field === 'string' && field) {
          target = entries.find((entry) =>
            (Array.isArray(entry['fields']) ? entry['fields'] : []).some((item: any) => {
              if (typeof item === 'string') return item === field;
              return isDict(item) && (item['name'] === field || item['field'] === field);
            }),
          );
        }
      }
      if (target !== undefined) target['constraints'].push(constraint);
    }
  }

  for (const requirement of _eligible(_requirements(artifacts))) {
    _dicts(requirement['data_entities']).forEach((entity, index) => {
      const name = pyStr(pyOr(pyOr(entity['name'], entity['id']), `entity-${index}`));
      addEntry(
        name,
        entity,
        requirement,
        pyOr(entity['source_refs'], pyOr(requirement['source_refs'], [])),
        false,
        pyOr(entity['operations'], requirement['operations']),
      );
    });
    _dicts(requirement['data_constraints']).forEach((constraint, index) => {
      const entityName = pyOr(pyOr(constraint['entity'], constraint['entity_name']), constraint['table']);
      const name = pyStr(pyOr(entityName, `constraint-${index}`));
      let entry = byName.get(name);
      if (entry === undefined) {
        entry = addEntry(
          name,
          { name, fields: [], constraints: [] },
          requirement,
          pyOr(requirement['source_refs'], []),
          false,
          null,
        );
      }
      entry['constraints'].push(constraint);
      if (!listContains(entry['requirements'], requirement)) {
        entry['requirements'].push(requirement);
      }
    });
  }

  return entries;
}

export function _entry_sources(entry: Obj): Obj[] {
  const sources: any[] = [entry['entity'], entry['source'], ...(entry['requirements'] ?? [])];
  return sources.filter(isDict);
}

export function _entry_requirement_ids(entry: Obj): string[] {
  const ids = new Set<string>();
  for (const source of [...(entry['requirements'] ?? []), entry['entity'], entry['source']]) {
    if (!isDict(source)) continue;
    const includeSelf =
      typeof source['priority'] === 'string' && Array.isArray(source['acceptance_criteria']);
    for (const item of _requirement_ids_of(source, { includeSelf })) ids.add(item);
  }
  return sortedStrings(ids);
}

export function _data_entity_target(entry: Obj): Obj {
  const name = entry['name'];
  const target: Obj = { type: 'data_entity', id: name, entity: name };
  const requirementIds = _entry_requirement_ids(entry);
  if (requirementIds.length > 0) target['requirement_ids'] = requirementIds;
  return target;
}

export function _entry_has_signal(entry: Obj, keys: string[]): boolean {
  return _entry_sources(entry).some((source) => _has_any_key(source, keys));
}

export function _is_mutation_name(name: string): boolean {
  const lowered = name.toLowerCase();
  return _DATA_MUTATION_KEYWORDS.some((keyword) => lowered.includes(keyword));
}

export function _entry_mutations(entry: Obj): Set<string> {
  const results = new Set<string>();
  for (const source of _entry_sources(entry)) {
    for (const key of [
      'operations', 'mutations', 'mutating_operations',
      'write_operations', 'actions',
    ]) {
      let value = source[key];
      if (typeof value === 'string') value = [value];
      if (!Array.isArray(value)) continue;
      for (const item of value) {
        let name: any = null;
        let method: any = null;
        if (typeof item === 'string') {
          name = item;
        } else if (isDict(item)) {
          name = pyOr(pyOr(pyOr(pyOr(item['name'], item['operation']), item['id']), item['action']), item['path']);
          method = item['method'];
        }
        if (typeof name !== 'string' || !name) continue;
        if (
          (typeof method === 'string' && _DATA_MUTATION_METHODS.has(method.toUpperCase()))
          || _is_mutation_name(name)
        ) {
          results.add(name);
        }
      }
    }
  }
  return results;
}

export function _entry_pending(entry: Obj): boolean {
  return _entry_sources(entry).some((source) => _is_pending(source));
}

export function _generate_data(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const dimensionId = dimension['id'];
  if (dimensionId === 'PARAM') return _generate_data_parameter(artifacts, dimension);
  const entries = _data_source_entries(artifacts);
  const obligations: Obj[] = [];

  if (dimensionId === 'CRUD') {
    if (entries.length === 0) {
      const target = { type: 'data_entity', id: 'data' };
      if (_item_selected(itemsForTier, target, _CRUD_ITEMS[0])) {
        obligations.push(_make_raw({
          family: 'data',
          dimension,
          coverageItem: _CRUD_ITEMS[0],
          target,
          sourceRefs: _stable_source_refs('data:CRUD'),
          status: 'pending',
          question: '存在 data_relation 模型但缺少可用实体声明，无法生成 CRUD 覆盖义务。',
        }));
      }
      return obligations;
    }
    for (const entry of entries) {
      const name = entry['name'];
      const target = _data_entity_target(entry);
      const baseStatus = _entry_pending(entry) ? 'pending' : 'uncovered';
      for (const itemId of _CRUD_ITEMS) {
        if (!_item_selected(itemsForTier, target, itemId)) continue;
        obligations.push(_make_raw({
          family: 'data',
          dimension,
          coverageItem: itemId,
          target,
          sourceRefs: entry['source_refs'],
          status: baseStatus,
          expectedValues: { entity: name },
          question: baseStatus === 'pending' ? _pending_question(name) : null,
        }));
      }
    }
    return obligations;
  }

  if (dimensionId === 'CONSTRAINT') {
    if (entries.length === 0) {
      const target = { type: 'data_entity', id: 'data' };
      if (_item_selected(itemsForTier, target, 'required')) {
        obligations.push(_make_raw({
          family: 'data',
          dimension,
          coverageItem: 'required',
          target,
          sourceRefs: _stable_source_refs('data:CONSTRAINT'),
          status: 'pending',
          question: '存在 data_relation 模型但缺少可用实体声明，无法生成约束覆盖义务。',
        }));
      }
      return obligations;
    }
    for (const entry of entries) {
      const name = entry['name'];
      const baseTarget = _data_entity_target(entry);
      const baseStatus = _entry_pending(entry) ? 'pending' : 'uncovered';
      if (entry['constraints'].length === 0) {
        if (_item_selected(itemsForTier, baseTarget, 'required')) {
          obligations.push(_make_raw({
            family: 'data',
            dimension,
            coverageItem: 'required',
            target: baseTarget,
            sourceRefs: entry['source_refs'],
            status: 'pending',
            expectedValues: { entity: name },
            question: `实体 ${name} 缺少字段约束声明，无法生成约束覆盖义务。`,
          }));
        }
        continue;
      }
      entry['constraints'].forEach((constraint: Obj, index: number) => {
        const rawType = _constraint_type(constraint);
        let status = baseStatus;
        let question: string | null = null;
        let itemId: string;
        if (rawType === null) {
          itemId = 'consistency';
          status = 'pending';
          question =
            `实体 ${name} 的第 ${index + 1} 个约束缺少 type/constraint，` +
            '无法推导约束覆盖义务。';
        } else {
          const normalized = _normalize_constraint(rawType);
          if (_DATA_CONSTRAINT_ITEMS.includes(normalized)) {
            itemId = normalized;
          } else {
            itemId = 'consistency';
            status = 'pending';
            question =
              `实体 ${name} 的约束类型 ${pyRepr(rawType)} 无法归类，` +
              '请补充受支持的约束类型。';
          }
        }
        const field = isDict(constraint) ? constraint['field'] : null;
        const target: Obj = { ...baseTarget, constraint: itemId };
        if (pyTruthy(field)) target['field'] = pyStr(field);
        if (!_item_selected(itemsForTier, target, itemId)) return;
        if (baseStatus === 'pending') question = _pending_question(name);
        obligations.push(_make_raw({
          family: 'data',
          dimension,
          coverageItem: itemId,
          target,
          sourceRefs: entry['source_refs'],
          status,
          expectedValues: { entity: name, constraint_type: itemId },
          question: status === 'pending' ? question : null,
        }));
      });
    }
    return obligations;
  }

  if (dimensionId in _DATA_LIFECYCLE_ITEMS) {
    const itemId = _DATA_LIFECYCLE_ITEMS[dimensionId];
    if (['IDEMPOTENCY', 'TRANSACTION', 'ROLLBACK'].includes(dimensionId)) {
      const mutate = new Set<string>();
      for (const entry of entries) {
        for (const operation of _entry_mutations(entry)) mutate.add(operation);
      }
      if (mutate.size > 0) {
        for (const operation of sortedStrings(mutate)) {
          const target: Obj = { type: 'data_mutation', id: operation };
          const operationRequirementIds = new Set<string>();
          for (const entry of entries) {
            if (_entry_mutations(entry).has(operation)) {
              for (const id of _entry_requirement_ids(entry)) operationRequirementIds.add(id);
            }
          }
          if (operationRequirementIds.size > 0) {
            target['requirement_ids'] = sortedStrings(operationRequirementIds);
          }
          if (!_item_selected(itemsForTier, target, itemId)) continue;
          const operationRefs: any[] = [];
          let operationPending = false;
          for (const entry of entries) {
            if (!_entry_mutations(entry).has(operation)) continue;
            operationRefs.push(...entry['source_refs']);
            if (_entry_pending(entry)) operationPending = true;
          }
          const status = operationPending ? 'pending' : 'uncovered';
          obligations.push(_make_raw({
            family: 'data',
            dimension,
            coverageItem: itemId,
            target,
            sourceRefs: operationRefs.length > 0 ? operationRefs : _stable_source_refs(`data:${dimensionId}`),
            status,
            expectedValues: { operation },
            question: operationPending ? _pending_question(operation) : null,
          }));
        }
        return obligations;
      }
      for (const entry of entries) {
        const name = entry['name'];
        const target = _data_entity_target(entry);
        if (!_item_selected(itemsForTier, target, itemId)) continue;
        obligations.push(_make_raw({
          family: 'data',
          dimension,
          coverageItem: itemId,
          target,
          sourceRefs: entry['source_refs'],
          status: 'pending',
          expectedValues: { entity: name },
          question: `实体 ${name} 未声明 mutation 操作，无法生成 ${itemId} 覆盖义务。`,
        }));
      }
      if (obligations.length > 0) return obligations;
    } else {
      const keys = _DATA_SIGNAL_KEYS[dimensionId];
      for (const entry of entries) {
        const name = entry['name'];
        const declared = _entry_has_signal(entry, keys);
        const pendingSource = _entry_pending(entry);
        const target = _data_entity_target(entry);
        if (!_item_selected(itemsForTier, target, itemId)) continue;
        let status: string;
        let question: string | null;
        if (pendingSource) {
          status = 'pending';
          question = _pending_question(name);
        } else {
          status = declared ? 'uncovered' : 'pending';
          question = declared ? null : `实体 ${name} 缺少 ${itemId} 相关声明，无法生成覆盖义务。`;
        }
        obligations.push(_make_raw({
          family: 'data',
          dimension,
          coverageItem: itemId,
          target,
          sourceRefs: entry['source_refs'],
          status,
          expectedValues: { entity: name },
          question,
        }));
      }
      if (obligations.length > 0) return obligations;
    }
    if (obligations.length === 0) {
      const target = { type: 'data_entity', id: 'data' };
      if (_item_selected(itemsForTier, target, itemId)) {
        obligations.push(_make_raw({
          family: 'data',
          dimension,
          coverageItem: itemId,
          target,
          sourceRefs: _stable_source_refs(`data:${dimensionId}`),
          status: 'pending',
          question: '缺少数据实体/操作声明，无法生成覆盖义务。',
        }));
      }
    }
    return obligations;
  }

  return obligations;
}

// ---------------------------------------------------------------------------
// interface
// ---------------------------------------------------------------------------

export const _STATUS_CODE_CLASSES = ['2xx', '4xx', '5xx'];
export const _INTERFACE_SECURITY_KEYS = [
  'security', 'security_schemes', 'auth', 'authn', 'authentication',
  'authorization', 'authz', 'scopes', 'roles', 'permissions',
];

export function _interface_target(iface: Obj): Obj {
  const operationId = pyStr(pyOr(pyOr(pyOr(iface['operation_id'], iface['id']), iface['name']), ''));
  const target: Obj = {
    type: 'interface_operation',
    id: operationId,
    operation_id: operationId,
  };
  const method = iface['method'];
  const path = pyOr(iface['path'], iface['route']);
  if (typeof method === 'string' && method) target['method'] = method.toUpperCase();
  if (typeof path === 'string' && path) target['path'] = path;
  const requirementIds = _requirement_ids_of(iface);
  if (requirementIds.length > 0) target['requirement_ids'] = requirementIds;
  const criticality = _interface_criticality_tier(iface);
  if (criticality) target['interface_criticality'] = criticality;
  return target;
}

export function _interface_operations(artifacts: Obj): Obj[] {
  const interfaces = _dicts(_interfaces(artifacts));
  if (interfaces.length > 0) {
    // Interface IR 一旦存在即以其为准；即使全部退役也不再回退到需求声明。
    return _eligible(interfaces);
  }
  const operations: Obj[] = [];
  for (const requirement of _eligible(_requirements(artifacts))) {
    _dicts(requirement['interfaces']).forEach((declaration, index) => {
      if (!isDict(declaration) || declaration['deprecated'] === true) return;
      const operation = { ...declaration };
      if (!('id' in operation)) {
        operation['id'] = pyOr(operation['operation_id'], `${requirement['id']}:${index}`);
      }
      if (!('source_refs' in operation)) {
        operation['source_refs'] = pyOr(requirement['source_refs'], []);
      }
      if (!('requirement_ids' in operation)) {
        operation['requirement_ids'] = _requirement_ids_of(requirement, { includeSelf: true });
      }
      operations.push(operation);
    });
  }
  return operations;
}

export function _interface_schema(parameter: Obj): Obj {
  const schema = parameter['schema'];
  return isDict(schema) ? schema : {};
}

export function _parameter_levels(parameter: Obj): any[] | null {
  for (const key of ['levels', 'values', 'enum']) {
    const levels = parameter[key];
    if (Array.isArray(levels) && levels.length > 0) return levels;
  }
  const schema = _interface_schema(parameter);
  const levels = schema['enum'];
  if (Array.isArray(levels) && levels.length > 0) return levels;
  return null;
}

export function _parameter_required(parameter: Obj): boolean {
  const value = parameter['required'];
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.toLowerCase() === 'true';
  return false;
}

export function _response_codes(iface: Obj): string[] {
  const codes = new Set<string>();
  const responses = iface['responses'];
  let values: any[] = [];
  if (isDict(responses)) values = Object.keys(responses);
  else if (Array.isArray(responses)) values = responses;
  for (const value of values) {
    if (typeof value === 'boolean') continue;
    let text: string;
    if (typeof value === 'number' || typeof value === 'string') {
      text = pyStr(value);
    } else if (isDict(value)) {
      const code = pyOr(value['code'], value['status']);
      text = code !== null && code !== undefined ? pyStr(code) : '';
    } else {
      continue;
    }
    if (text.length === 3 && /^\d{3}$/.test(text)) codes.add(text);
  }
  const details = iface['response_details'];
  if (isDict(details)) {
    for (const key of Object.keys(details)) {
      if (key.length === 3 && /^\d{3}$/.test(key)) codes.add(key);
    }
  }
  return sortedStrings(codes);
}

export function _status_class(code: string): string | null {
  if (code.length === 3 && /^\d{3}$/.test(code)) return code[0] + 'xx';
  return null;
}

export function _interface_declares(iface: Obj, keys: string[]): boolean {
  if (_has_any_key(iface, keys)) return true;
  const security = iface['security'];
  return isDict(security) && _has_any_key(security, keys);
}

export function _interface_param_names(iface: Obj): string[] {
  const names: string[] = [];
  for (const parameter of _dicts(iface['parameters'])) {
    const name = parameter['name'];
    if (typeof name === 'string' && name) names.push(name);
  }
  return names;
}

export function _generate_interface(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const dimensionId = dimension['id'];
  if (dimensionId === null || dimensionId === undefined) return [];
  const obligations: Obj[] = [];
  for (const iface of _interface_operations(artifacts)) {
    const baseTarget = _interface_target(iface);
    const operationId = baseTarget['operation_id'];
    const baseStatus = _is_pending(iface) ? 'pending' : 'uncovered';
    const sourceRefs = pyOr(iface['source_refs'], []);
    const parameters = _dicts(iface['parameters']);

    const add = (
      coverageItem: string,
      target: Obj,
      expected: Obj,
      options: { status?: string; question?: string | null } = {},
    ): void => {
      if (!_item_selected(itemsForTier, target, coverageItem)) return;
      let status = options.status ?? baseStatus;
      let question = options.question ?? null;
      if (status === 'pending') {
        question = question || _pending_question(operationId);
      }
      obligations.push(_make_raw({
        family: 'interface',
        dimension,
        coverageItem,
        target,
        sourceRefs,
        status,
        expectedValues: expected,
        question: status === 'pending' ? question : null,
      }));
    };

    if (dimensionId === 'OP') {
      const expected: Obj = { operation_id: operationId };
      if ('method' in baseTarget) expected['method'] = baseTarget['method'];
      if ('path' in baseTarget) expected['path'] = baseTarget['path'];
      add('operation', baseTarget, expected);
      continue;
    }

    if (['PARAM-REQUIRED', 'PARAM-OPTIONAL'].includes(dimensionId)) {
      const itemId = dimensionId === 'PARAM-REQUIRED' ? 'parameter_required' : 'parameter_optional';
      const wanted = parameters.filter(
        (parameter) => _parameter_required(parameter) === (dimensionId === 'PARAM-REQUIRED'),
      );
      if (wanted.length === 0) {
        add(itemId, baseTarget, { operation_id: operationId }, {
          status: 'pending',
          question: `接口 ${operationId} 缺少${itemId}对应参数声明，无法生成参数覆盖义务。`,
        });
        continue;
      }
      for (const parameter of wanted) {
        const name = pyStr(pyOr(parameter['name'], ''));
        if (!name) continue;
        const target = { ...baseTarget, parameter: name };
        const expected: Obj = { operation_id: operationId, parameter_name: name };
        const declared = pyOr(parameter['in'], parameter['location']);
        if (typeof declared === 'string' && declared) expected['parameter_location'] = declared;
        add(itemId, target, expected);
      }
      continue;
    }

    if (dimensionId === 'ENUM') {
      const enumParams = parameters.filter((parameter) => _parameter_levels(parameter) !== null);
      if (enumParams.length === 0) {
        add('enum', baseTarget, { operation_id: operationId }, {
          status: 'pending',
          question: `接口 ${operationId} 缺少枚举参数声明，无法生成枚举覆盖义务。`,
        });
        continue;
      }
      for (const parameter of enumParams) {
        const name = pyStr(pyOr(parameter['name'], ''));
        add('enum', { ...baseTarget, parameter: name }, {
          operation_id: operationId,
          parameter_name: name,
          allowed_values: _parameter_levels(parameter),
        });
      }
      continue;
    }

    if (dimensionId === 'FORMAT') {
      const formatted: [Obj, string][] = [];
      for (const parameter of parameters) {
        const schema = _interface_schema(parameter);
        const value = pyOr(pyOr(pyOr(parameter['format'], schema['format']), parameter['pattern']), schema['pattern']);
        if (typeof value === 'string' && value) formatted.push([parameter, value]);
      }
      if (formatted.length === 0) {
        add('format', baseTarget, { operation_id: operationId }, {
          status: 'pending',
          question: `接口 ${operationId} 缺少格式约束声明，无法生成格式覆盖义务。`,
        });
        continue;
      }
      for (const [parameter, value] of formatted) {
        const name = pyStr(pyOr(parameter['name'], ''));
        add('format', { ...baseTarget, parameter: name }, {
          operation_id: operationId,
          parameter_name: name,
          expected_format: value,
        });
      }
      continue;
    }

    if (dimensionId === 'BOUNDARY') {
      const bounded: Obj[] = [];
      for (const parameter of parameters) {
        const schema = _interface_schema(parameter);
        const merged = { ...parameter, ...schema };
        if (_has_any_key(merged, ['min', 'max', 'minimum', 'maximum', 'minLength', 'maxLength'])) {
          bounded.push(parameter);
        }
      }
      if (bounded.length === 0) {
        add('parameter_boundary', baseTarget, { operation_id: operationId }, {
          status: 'pending',
          question: `接口 ${operationId} 缺少参数边界声明，无法生成边界覆盖义务。`,
        });
        continue;
      }
      for (const parameter of bounded) {
        const name = pyStr(pyOr(parameter['name'], ''));
        add('parameter_boundary', { ...baseTarget, parameter: name }, {
          operation_id: operationId,
          parameter_name: name,
          boundary_field: name,
        });
      }
      continue;
    }

    if (dimensionId === 'BODY') {
      const bodyParameters = parameters.filter(
        (parameter) => ['body', 'formData'].includes(parameter['in']) || parameter['location'] === 'body',
      );
      if (bodyParameters.length === 0) {
        add('body', baseTarget, { operation_id: operationId }, {
          status: 'pending',
          question: `接口 ${operationId} 缺少请求体声明，无法生成请求体覆盖义务。`,
        });
        continue;
      }
      for (const parameter of bodyParameters) {
        const name = pyStr(pyOr(parameter['name'], 'body'));
        add('body', { ...baseTarget, body: name }, {
          operation_id: operationId,
          parameter_name: name,
        });
      }
      continue;
    }

    if (['STATUS-2XX', 'STATUS-4XX', 'STATUS-5XX'].includes(dimensionId)) {
      const statusClass = dimensionId.split('-').slice(1).join('-').toLowerCase();
      const itemId = 'status_' + statusClass;
      const codes = _response_codes(iface).filter((code) => _status_class(code) === statusClass);
      if (codes.length === 0) {
        add(itemId, { ...baseTarget, status: statusClass }, {
          operation_id: operationId,
          expected_status: statusClass,
        }, {
          status: 'pending',
          question: `接口 ${operationId} 缺少 ${statusClass} 响应声明，无法生成状态码覆盖义务。`,
        });
        continue;
      }
      const details = isDict(iface['response_details']) ? iface['response_details'] : {};
      for (const code of codes) {
        const expected = {
          operation_id: operationId,
          status_code: code,
          expected_status: code,
        };
        const description = details[code];
        let status = baseStatus;
        let question: string | null = null;
        if ((description === null || description === undefined) && Object.keys(details).length > 0) {
          status = 'pending';
          question =
            `接口 ${operationId} 的 ${code} 响应缺少 response_details，` +
            '无法推导响应契约。';
        }
        add(itemId, { ...baseTarget, status: statusClass, code }, expected, { status, question });
      }
      continue;
    }

    if (dimensionId === 'ERROR-BODY') {
      const errorCodes = _response_codes(iface).filter((code) =>
        ['4xx', '5xx'].includes(_status_class(code) as string),
      );
      const details = isDict(iface['response_details']) ? iface['response_details'] : {};
      const detailed = errorCodes.some((code) => {
        const entry = details[code];
        return isDict(entry) && _has_any_key(entry, ['schema', 'content', 'description']);
      });
      const status = errorCodes.length > 0 && detailed ? baseStatus : 'pending';
      let question: string | null = null;
      if (errorCodes.length === 0) {
        question = `接口 ${operationId} 缺少 4xx/5xx 响应，无法生成错误响应体覆盖义务。`;
      } else if (!detailed) {
        question =
          `接口 ${operationId} 的错误响应缺少 schema/content/description，` +
          '无法生成错误响应体覆盖义务。';
      }
      add('error_body', baseTarget, {
        operation_id: operationId,
        expected_status: errorCodes.length > 0 ? errorCodes : null,
      }, { status, question });
      continue;
    }

    if (['AUTHN', 'AUTHZ'].includes(dimensionId)) {
      const itemId = dimensionId === 'AUTHN' ? 'authn' : 'authz';
      const keys = dimensionId === 'AUTHN'
        ? ['security', 'auth', 'authn', 'authentication', 'security_schemes']
        : ['security', 'authz', 'authorization', 'scopes', 'roles', 'permissions'];
      const declared = _interface_declares(iface, keys);
      add(itemId, baseTarget, { operation_id: operationId, security_control: itemId }, {
        status: declared ? baseStatus : 'pending',
        question: declared ? null : `接口 ${operationId} 未声明 ${itemId}，无法生成安全覆盖义务。`,
      });
      continue;
    }

    if (dimensionId === 'CONTENT-TYPE') {
      const value = pyOr(pyOr(iface['content_type'], iface['consumes']), iface['produces']);
      const declared = value !== null && value !== undefined;
      const expected: Obj = { operation_id: operationId };
      if (typeof value === 'string') expected['content_type'] = value;
      add('content_type', baseTarget, expected, {
        status: declared ? baseStatus : 'pending',
        question: declared ? null : `接口 ${operationId} 未声明 content-type，无法生成内容类型覆盖义务。`,
      });
      continue;
    }

    if (dimensionId === 'IDEMPOTENCY') {
      const method = pyStr(pyOr(baseTarget['method'], '')).toUpperCase();
      const declared =
        ['GET', 'PUT', 'DELETE', 'HEAD', 'OPTIONS'].includes(method) ||
        _interface_declares(iface, ['idempotency', 'idempotent', 'idempotency_key']);
      add('idempotency', baseTarget, { operation_id: operationId }, {
        status: declared ? baseStatus : 'pending',
        question: declared ? null : `接口 ${operationId} 未声明幂等语义，无法生成幂等覆盖义务。`,
      });
      continue;
    }

    if (dimensionId === 'PAGINATION') {
      const method = pyStr(pyOr(baseTarget['method'], 'GET')).toUpperCase();
      const paramNames = new Set(_interface_param_names(iface).map((name) => name.toLowerCase()));
      const declared =
        _interface_declares(iface, ['pagination', 'page', 'limit', 'offset', 'cursor']) ||
        ['page', 'limit', 'offset', 'cursor'].some((name) => paramNames.has(name));
      if (method !== 'GET' && !declared) continue;
      add('pagination', baseTarget, { operation_id: operationId }, {
        status: declared ? baseStatus : 'pending',
        question: declared ? null : `接口 ${operationId} 未声明分页参数，无法生成分页覆盖义务。`,
      });
      continue;
    }

    if (dimensionId === 'SORT-FILTER') {
      const method = pyStr(pyOr(baseTarget['method'], 'GET')).toUpperCase();
      const paramNames = new Set(_interface_param_names(iface).map((name) => name.toLowerCase()));
      const declared =
        _interface_declares(iface, ['sort', 'order', 'filter', 'query', 'q']) ||
        ['sort', 'order', 'filter', 'q', 'sort_by'].some((name) => paramNames.has(name));
      if (method !== 'GET' && !declared) continue;
      add('sort_filter', baseTarget, { operation_id: operationId }, {
        status: declared ? baseStatus : 'pending',
        question: declared ? null : `接口 ${operationId} 未声明排序/过滤参数，无法生成覆盖义务。`,
      });
      continue;
    }

    if (dimensionId === 'VERSION') {
      const path = pyStr(pyOr(baseTarget['path'], ''));
      const declared = Boolean(
        pyOr(pyOr(iface['version'], iface['api_version']), null) || /\/v\d+(\/|$)/.test(path),
      );
      const expected: Obj = { operation_id: operationId };
      const version = pyOr(iface['version'], iface['api_version']);
      if (typeof version === 'string') expected['expected_version'] = version;
      add('version', baseTarget, expected, {
        status: declared ? baseStatus : 'pending',
        question: declared ? null : `接口 ${operationId} 未声明版本策略，无法生成版本覆盖义务。`,
      });
      continue;
    }

    if (dimensionId === 'RATE-LIMIT') {
      const declared = _interface_declares(
        iface,
        ['rate_limit', 'rate-limit', 'ratelimit', 'throttle', 'quota', 'limits'],
      );
      add('rate_limit', baseTarget, { operation_id: operationId }, {
        status: declared ? baseStatus : 'pending',
        question: declared ? null : `接口 ${operationId} 未声明限流策略，无法生成限流覆盖义务。`,
      });
      continue;
    }
  }

  return obligations;
}

// ---------------------------------------------------------------------------
// quality
// ---------------------------------------------------------------------------

export const _QUALITY_ITEMS: Record<string, string> = {
  PERF: 'perf',
  RELIABILITY: 'reliability',
  COMPATIBILITY: 'compatibility',
  INTERACTION: 'interaction',
  MAINTAINABILITY: 'maintainability',
  FLEXIBILITY: 'flexibility',
  SAFETY: 'safety',
  OBSERVABILITY: 'observability',
};
export const _QUALITY_SIGNALS: Record<string, string[]> = {
  PERF: ['performance', 'performance_requirements', 'response_time_ms', 'latency_ms', 'throughput', 'tps', 'sla', 'perf'],
  RELIABILITY: ['reliability', 'availability', 'uptime', 'mtbf', 'mttr', 'rto', 'rpo', 'failover', 'reliability_requirements'],
  COMPATIBILITY: ['compatibility', 'compatibility_matrix', 'supported_versions', 'platforms', 'browsers', 'devices'],
  INTERACTION: ['interaction', 'usability', 'accessibility', 'ux', 'interaction_requirements'],
  MAINTAINABILITY: ['maintainability', 'modularity', 'extension_points', 'code_quality'],
  FLEXIBILITY: ['flexibility', 'configurability', 'configuration', 'extensibility'],
  SAFETY: ['safety', 'safety_requirements', 'hazard', 'hazards', 'fail_safe'],
  OBSERVABILITY: ['observability', 'logging', 'metrics', 'tracing', 'monitoring', 'alerting', 'telemetry'],
};

export function _signal_value(sources: Iterable<any>, keys: string[]): [boolean, any] {
  for (const source of sources) {
    if (!isDict(source)) continue;
    for (const key of keys) {
      const value = source[key];
      if (!isNoneOrEmpty(value)) return [true, value];
    }
    for (const nestedKey of ['quality', 'quality_requirements', 'security']) {
      const nested = source[nestedKey];
      if (isDict(nested)) {
        for (const key of keys) {
          const value = nested[key];
          if (!isNoneOrEmpty(value)) return [true, value];
        }
      }
    }
  }
  return [false, null];
}

export function _generate_quality(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const dimensionId = dimension['id'];
  const itemId = _QUALITY_ITEMS[dimensionId];
  if (itemId === undefined) return [];
  const obligations: Obj[] = [];
  const keys = _QUALITY_SIGNALS[dimensionId];
  for (const requirement of _eligible(_requirements(artifacts))) {
    if (requirement['type'] !== 'nonfunctional') continue;
    const requirementId = pyStr(pyOr(requirement['id'], ''));
    const target = { type: 'quality_requirement', id: requirementId };
    if (!_item_selected(itemsForTier, target, itemId)) continue;
    const [declared, value] = _signal_value([requirement], keys);
    let status: string;
    let question: string | null;
    if (_is_pending(requirement)) {
      status = 'pending';
      question = _pending_question(requirementId);
    } else if (declared) {
      status = 'uncovered';
      question = null;
    } else {
      status = 'pending';
      question =
        `非功能需求 ${requirementId} 未声明 ${itemId} 的阈值/矩阵/信号，` +
        '无法生成可验证的非功能覆盖义务。';
    }
    const expected: Obj = { requirement_id: requirementId };
    if (declared && (typeof value === 'string' || typeof value === 'number') && typeof value !== 'boolean') {
      expected['expected_threshold'] = value;
    }
    obligations.push(_make_raw({
      family: 'quality',
      dimension,
      coverageItem: itemId,
      target,
      sourceRefs: pyOr(requirement['source_refs'], []),
      status,
      expectedValues: expected,
      question,
    }));
  }
  return obligations;
}

// ---------------------------------------------------------------------------
// security
// ---------------------------------------------------------------------------

export const _SECURITY_ITEMS: Record<string, string> = {
  AUTHN: 'authn',
  AUTHZ: 'authz',
  SESSION: 'session',
  INPUT: 'input',
  'BUSINESS-LOGIC': 'business_logic',
  'ERROR-LEAK': 'error_leak',
  CRYPTO: 'crypto',
  CLIENT: 'client',
};
export const _SECURITY_SIGNALS: Record<string, string[]> = {
  AUTHN: ['authn', 'authentication', 'login', 'mfa', 'password'],
  AUTHZ: ['authz', 'authorization', 'access_control', 'scopes', 'permissions', 'roles'],
  SESSION: ['session', 'session_timeout', 'token', 'token_expiry', 'logout'],
  INPUT: ['input', 'input_validation', 'validation', 'sanitization', 'injection'],
  'BUSINESS-LOGIC': ['business_logic', 'business-logic', 'abuse', 'rate_limit', 'fraud', 'replay'],
  'ERROR-LEAK': ['error_handling', 'error-handling', 'error_leak', 'error_leakage', 'sensitive_logging', 'error_messages'],
  CRYPTO: ['crypto', 'encryption', 'encrypted', 'hashing', 'tls', 'signature'],
  CLIENT: ['client', 'client_validation', 'csp', 'cors', 'headers', 'cookie'],
};

export function _security_sources(artifacts: Obj): Obj[] {
  const sources: Obj[] = [];
  for (const requirement of _eligible(_requirements(artifacts))) {
    if (!_has_any_key(requirement, ['security', 'security_requirements', 'sensitive_data'])) continue;
    sources.push({
      id: pyStr(pyOr(requirement['id'], '')),
      kind: 'requirement',
      source: requirement,
      source_refs: pyOr(requirement['source_refs'], []),
    });
  }
  for (const iface of _eligible(_interfaces(artifacts))) {
    if (!_has_any_key(iface, ['security', 'security_requirements', 'auth', 'security_schemes'])) continue;
    const operationId = pyStr(pyOr(iface['operation_id'], iface['id'] ?? ''));
    sources.push({
      id: operationId,
      kind: 'interface',
      source: iface,
      source_refs: pyOr(iface['source_refs'], []),
    });
  }
  return sources;
}

export function _generate_security(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const dimensionId = dimension['id'];
  const itemId = _SECURITY_ITEMS[dimensionId];
  if (itemId === undefined) return [];
  const keys = _SECURITY_SIGNALS[dimensionId];
  const obligations: Obj[] = [];
  for (const source of _security_sources(artifacts)) {
    const target = {
      type: 'security_scope',
      id: source['id'],
      kind: source['kind'],
    };
    if (!_item_selected(itemsForTier, target, itemId)) continue;
    const [declared] = _signal_value([source['source']], keys);
    let status: string;
    let question: string | null;
    if (_is_pending(source['source'])) {
      status = 'pending';
      question = _pending_question(source['id']);
    } else if (declared) {
      status = 'uncovered';
      question = null;
    } else {
      status = 'pending';
      question =
        `${source['kind']} ${source['id']} 未声明 ${itemId} 安全要求，` +
        '无法生成安全覆盖义务。';
    }
    obligations.push(_make_raw({
      family: 'security',
      dimension,
      coverageItem: itemId,
      target,
      sourceRefs: source['source_refs'],
      status,
      expectedValues: { security_control: itemId },
      question,
    }));
  }
  return obligations;
}

// ---------------------------------------------------------------------------
// time
// ---------------------------------------------------------------------------

export const _TIME_ITEMS: Record<string, string> = {
  TZ: 'tz',
  DST: 'dst',
  LEAP: 'leap',
  'MONTH-END': 'month_end',
  EXPIRY: 'expiry',
  SCHEDULE: 'schedule',
  'CLOCK-SKEW': 'clock_skew',
};
export const _TIME_FIELD_KEYS = [
  'temporal_fields', 'date_fields', 'datetime_fields',
  'expiry_fields', 'schedule_fields',
];
export const _LEAP_KEYS = ['leap', 'leap_year', 'leap_day', 'leap_second'];
export const _MONTH_END_KEYS = ['month_end', 'end_of_month', 'month_boundary'];
export const _EXPIRY_KEYS = ['expiry', 'expires_at', 'expiry_policy', 'ttl', 'retention'];
export const _SCHEDULE_KEYS = ['schedule', 'cron', 'recurrence', 'due_at'];
export const _CLOCK_SKEW_KEYS = ['clock_skew', 'clock_sync', 'skew_tolerance', 'time_tolerance'];

function _field_entries(requirement: Obj, keys: readonly string[]): Obj[] {
  const entries: Obj[] = [];
  const requirementId = pyStr(pyOr(requirement['id'], ''));
  for (const key of keys) {
    let rawFields = requirement[key];
    if (isDict(rawFields)) {
      rawFields = [rawFields];
    } else if (
      (typeof rawFields === 'string' || typeof rawFields === 'number') &&
      typeof rawFields !== 'boolean'
    ) {
      rawFields = [rawFields];
    }
    if (!Array.isArray(rawFields)) continue;
    rawFields.forEach((raw: any, index: number) => {
      let field: Obj;
      if (typeof raw === 'string') {
        field = { field: raw };
      } else if (isDict(raw)) {
        field = { ...raw };
      } else if (typeof raw === 'number' && typeof raw !== 'boolean') {
        field = { field: pyStr(raw) };
      } else {
        return;
      }
      const name = pyOr(pyOr(pyOr(field['field'], field['name']), field['id']), `${key}-${index}`);
      entries.push({
        requirement,
        requirement_id: requirementId,
        field,
        name: pyStr(name),
        roles: new Set<string>(),
        source_refs: pyOr(requirement['source_refs'], []),
        field_key: key,
      });
    });
  }
  return entries;
}

export function _temporal_field_entries(artifacts: Obj): Obj[] {
  const entries: Obj[] = [];
  for (const requirement of _eligible(_requirements(artifacts))) {
    for (const entry of _field_entries(requirement, _TIME_FIELD_KEYS)) {
      const field = entry['field'];
      const key = entry['field_key'];
      const text = ['field', 'name', 'role', 'kind', 'description']
        .map((item) => pyStr(pyOr(field[item], '')))
        .join(' ')
        .toLowerCase();
      const roles: Set<string> = entry['roles'];
      if (
        key === 'expiry_fields' ||
        text.includes('expire') || text.includes('expiry') || text.includes('expires') ||
        text.includes('ttl') || text.includes('valid_until')
      ) {
        roles.add('expiry');
      }
      if (
        key === 'schedule_fields' ||
        text.includes('schedule') || text.includes('cron') ||
        text.includes('remind') || text.includes('due')
      ) {
        roles.add('schedule');
      }
      entries.push(entry);
    }
  }
  return entries;
}

export function _field_is_date_like(field: Obj): boolean {
  const text = ['format', 'value_type', 'type']
    .map((item) => pyStr(pyOr(field[item], '')))
    .join(' ')
    .toLowerCase();
  return ['date', 'datetime', 'timestamp', 'iso-8601', 'iso8601'].some((marker) => text.includes(marker));
}

export function _known_timezone(field: Obj): string | null {
  const timezone = pyOr(field['timezone'], field['tz']);
  if (typeof timezone !== 'string' || !timezone.trim()) return null;
  if (['unknown', 'unspecified', 'n/a', 'none'].includes(timezone.trim().toLowerCase())) return null;
  return timezone;
}

export function _generate_time(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const dimensionId = dimension['id'];
  const itemId = _TIME_ITEMS[dimensionId];
  if (itemId === undefined) return [];
  const obligations: Obj[] = [];
  for (const entry of _temporal_field_entries(artifacts)) {
    const field = entry['field'];
    const requirement = entry['requirement'];
    const name = entry['name'];
    const requirementId = entry['requirement_id'];
    const roles: Set<string> = entry['roles'];
    if (dimensionId === 'EXPIRY' && !roles.has('expiry')) continue;
    if (dimensionId === 'SCHEDULE' && !roles.has('schedule')) continue;
    if (['LEAP', 'MONTH-END', 'CLOCK-SKEW'].includes(dimensionId) && !_field_is_date_like(field)) continue;

    const timezone = _known_timezone(field);
    const sources = [requirement, field];
    let status = 'uncovered';
    let question: string | null = null;
    const expected: Obj = { temporal_field: name, requirement_id: requirementId };

    if (dimensionId === 'TZ') {
      if (timezone === null) {
        status = 'pending';
        question = `时间字段 ${name} 的 timezone 为 unknown/缺失，无法生成时区覆盖义务。`;
      } else {
        expected['timezone'] = timezone;
      }
    } else if (dimensionId === 'DST') {
      if (timezone === null) {
        status = 'pending';
        question = `时间字段 ${name} 缺少确定时区，无法生成夏令时覆盖义务。`;
      } else if (!_signal_value(sources, ['dst', 'daylight_saving'])[0]) {
        status = 'pending';
        question = `时间字段 ${name} 未声明夏令时处理策略，无法生成 DST 覆盖义务。`;
      } else {
        expected['timezone'] = timezone;
      }
    } else if (dimensionId === 'LEAP') {
      if (!_signal_value(sources, _LEAP_KEYS)[0]) {
        status = 'pending';
        question = `时间字段 ${name} 未声明闰年/闰日策略，无法生成覆盖义务。`;
      }
    } else if (dimensionId === 'MONTH-END') {
      if (!_signal_value(sources, _MONTH_END_KEYS)[0]) {
        status = 'pending';
        question = `时间字段 ${name} 未声明月末处理策略，无法生成覆盖义务。`;
      }
    } else if (dimensionId === 'EXPIRY') {
      if (!_signal_value(sources, _EXPIRY_KEYS)[0]) {
        status = 'pending';
        question = `到期字段 ${name} 缺少到期策略/阈值，无法生成覆盖义务。`;
      }
    } else if (dimensionId === 'SCHEDULE') {
      if (!_signal_value(sources, _SCHEDULE_KEYS)[0]) {
        status = 'pending';
        question = `调度字段 ${name} 缺少调度策略，无法生成覆盖义务。`;
      }
    } else if (dimensionId === 'CLOCK-SKEW') {
      if (!_signal_value(sources, _CLOCK_SKEW_KEYS)[0]) {
        status = 'pending';
        question = `时间字段 ${name} 未声明时钟偏移容忍度，无法生成覆盖义务。`;
      }
    }

    if (_is_pending(requirement)) {
      status = 'pending';
      question = _pending_question(requirementId);
    }

    const target = {
      type: 'temporal_field',
      id: name,
      requirement_id: requirementId,
      field: name,
    };
    if (!_item_selected(itemsForTier, target, itemId)) continue;
    obligations.push(_make_raw({
      family: 'time',
      dimension,
      coverageItem: itemId,
      target,
      sourceRefs: entry['source_refs'],
      status,
      expectedValues: expected,
      question,
    }));
  }
  return obligations;
}

// ---------------------------------------------------------------------------
// i18n
// ---------------------------------------------------------------------------

export const _I18N_ITEMS: Record<string, string> = {
  UNICODE: 'unicode',
  RTL: 'rtl',
  'LOCALE-FORMAT': 'locale_format',
  CURRENCY: 'currency',
  'TEXT-LENGTH': 'text_length',
  COLLATION: 'collation',
};
export const _I18N_FIELD_KEYS = ['locale_fields', 'currency_fields', 'language_fields'];
export const _I18N_SIGNALS: Record<string, string[]> = {
  UNICODE: ['unicode', 'utf8', 'utf-8', 'encoding', 'normalization'],
  RTL: ['rtl', 'right_to_left', 'direction', 'bidi'],
  'LOCALE-FORMAT': ['locale', 'locale_format', 'date_format', 'number_format', 'format'],
  CURRENCY: ['currency', 'currency_code', 'money', 'amount'],
  'TEXT-LENGTH': ['text_length', 'max_length', 'min_length', 'length'],
  COLLATION: ['collation', 'sort', 'sort_order', 'case_sensitive'],
};

export function _locale_field_entries(artifacts: Obj): Obj[] {
  const entries: Obj[] = [];
  for (const requirement of _eligible(_requirements(artifacts))) {
    for (const entry of _field_entries(requirement, _I18N_FIELD_KEYS)) {
      const field = entry['field'];
      const key = entry['field_key'];
      const text = ['field', 'name', 'role', 'kind', 'language']
        .map((item) => pyStr(pyOr(field[item], '')))
        .join(' ')
        .toLowerCase();
      const roles: Set<string> = entry['roles'];
      if (
        key === 'currency_fields' ||
        text.includes('currency') || text.includes('amount') ||
        text.includes('price') || text.includes('money')
      ) {
        roles.add('currency');
      }
      if (key === 'language_fields') roles.add('language');
      entries.push(entry);
    }
  }
  return entries;
}

export function _generate_i18n(
  artifacts: Obj,
  dimension: Obj,
  itemsForTier: (target: Obj) => Obj[],
): Obj[] {
  const dimensionId = dimension['id'];
  const itemId = _I18N_ITEMS[dimensionId];
  if (itemId === undefined) return [];
  const keys = _I18N_SIGNALS[dimensionId];
  const obligations: Obj[] = [];
  for (const entry of _locale_field_entries(artifacts)) {
    const field = entry['field'];
    const requirement = entry['requirement'];
    const name = entry['name'];
    let [declared] = _signal_value([requirement, field], keys);
    if (dimensionId === 'CURRENCY' && !(entry['roles'].has('currency') || declared)) {
      declared = false;
    }
    let status: string;
    let question: string | null;
    if (_is_pending(requirement)) {
      status = 'pending';
      question = _pending_question(entry['requirement_id']);
    } else if (declared) {
      status = 'uncovered';
      question = null;
    } else {
      status = 'pending';
      question = `本地化字段 ${name} 未声明 ${itemId} 处理策略，无法生成国际化覆盖义务。`;
    }
    const target = {
      type: 'locale_field',
      id: name,
      requirement_id: entry['requirement_id'],
      field: name,
    };
    if (!_item_selected(itemsForTier, target, itemId)) continue;
    obligations.push(_make_raw({
      family: 'i18n',
      dimension,
      coverageItem: itemId,
      target,
      sourceRefs: entry['source_refs'],
      status,
      expectedValues: {
        locale_field: name,
        requirement_id: entry['requirement_id'],
      },
      question,
    }));
  }
  return obligations;
}

// ---------------------------------------------------------------------------
// L4 参数模型 / 组合覆盖
// ---------------------------------------------------------------------------

export const _MAX_PARAM_COMBINATIONS = 200000;

export function _value_equal(left: any, right: any): boolean {
  if ((typeof left === 'boolean') !== (typeof right === 'boolean')) return false;
  return pyEqual(left, right);
}

export function _canonical_value(value: any): string {
  return pyJsonDumps(value, { defaultStr: true });
}

export function extract_parameters(artifacts: any): Obj {
  const sourceArtifacts = isDict(artifacts) ? artifacts : {};
  const factors: Obj[] = [];
  const seen = new Set<string>();
  const constraints: Obj[] = [];
  let model: Obj | null = null;
  let source: string | null = null;
  let sourceRefs: any[] = [];
  let strength = 2;

  const addFactor = (name: any, levels: any): void => {
    if (typeof name !== 'string' || !name || seen.has(name)) return;
    if (!Array.isArray(levels) || levels.length === 0) return;
    seen.add(name);
    factors.push({ name, levels: [...levels] });
  };

  for (const candidate of _eligible(_models(sourceArtifacts))) {
    if (candidate['type'] !== 'parameter_model') continue;
    if (model === null) {
      model = candidate;
      source = 'parameter_model';
      sourceRefs = pyOr(candidate['source_refs'], []);
      const candidateStrength = candidate['strength'];
      if (typeof candidateStrength === 'number' && Number.isInteger(candidateStrength) && typeof candidateStrength !== 'boolean') {
        strength = candidateStrength;
      }
    }
    for (const parameter of _dicts(candidate['parameters'])) {
      addFactor(parameter['name'], _parameter_levels(parameter));
    }
    for (const key of ['constraints', 'constraint']) {
      constraints.push(..._dicts(candidate[key]));
    }
  }

  // Interface IR 因子始终合并（即使存在 parameter_model），按名称去重。
  const interfaceRefs: any[] = [];
  for (const iface of _eligible(_interfaces(sourceArtifacts))) {
    for (const parameter of _dicts(iface['parameters'])) {
      addFactor(parameter['name'], _parameter_levels(parameter));
    }
    interfaceRefs.push(...pyOr(iface['source_refs'], []));
  }
  if (model === null && factors.length > 0) {
    source = 'interface';
    sourceRefs = interfaceRefs;
  }

  for (const requirement of _eligible(_requirements(sourceArtifacts))) {
    for (const key of ['parameters', 'inputs', 'factors']) {
      const value = requirement[key];
      if (isDict(value)) {
        for (const [name, levels] of Object.entries(value)) addFactor(name, levels);
      } else if (Array.isArray(value)) {
        for (const parameter of _dicts(value)) {
          addFactor(pyOr(parameter['name'], parameter['id']), _parameter_levels(parameter));
        }
      }
    }
    constraints.push(..._dicts(requirement['parameter_constraints']));
    if (factors.length > 0 && source === null) {
      source = 'requirement';
      sourceRefs = pyOr(requirement['source_refs'], []);
    }
  }

  return {
    model,
    model_id: isDict(model) && pyTruthy(model['id']) ? pyStr(model['id']) : null,
    source,
    factors,
    constraints,
    strength,
    source_refs: sourceRefs,
  };
}

export function _condition_matches(condition: any, values: Obj): boolean {
  if (!isDict(condition) || Object.keys(condition).length === 0) return false;
  if (!Object.keys(condition).every((key) => key in values)) return false;
  return Object.entries(condition).every(([key, expected]) => _value_equal(values[key], expected));
}

export function _parameter_combo_excluded(values: Obj, constraints: any[]): boolean {
  for (const constraint of constraints) {
    if (!isDict(constraint)) continue;
    for (const key of ['exclude', 'invalid', 'forbidden']) {
      let items = constraint[key];
      if (isDict(items)) items = [items];
      for (const condition of _dicts(items)) {
        if (_condition_matches(condition, values)) return true;
      }
    }
    const when = constraint['when'];
    if (_condition_matches(when, values)) {
      if (constraint['exclude'] === true) return true;
      const then = pyOr(constraint['then'], constraint['require']);
      if (isDict(then) && Object.keys(then).length > 0) {
        if (!Object.entries(then).every(([key, expected]) => _value_equal(values[key], expected))) {
          return true;
        }
      }
    }
  }
  return false;
}

function combinations(n: number, t: number): number[][] {
  const result: number[][] = [];
  const current: number[] = [];
  const walk = (start: number): void => {
    if (current.length === t) {
      result.push([...current]);
      return;
    }
    for (let index = start; index < n; index += 1) {
      current.push(index);
      walk(index + 1);
      current.pop();
    }
  };
  walk(0);
  return result;
}

export function generate_tuples(parameters: any, strength = 2): Obj[] {
  const source = isDict(parameters) ? parameters : {};
  const factors = (Array.isArray(source['factors']) ? source['factors'] : []).filter(
    (factor: any) =>
      isDict(factor) &&
      typeof factor['name'] === 'string' &&
      factor['name'] &&
      Array.isArray(factor['levels']) &&
      factor['levels'].length > 0,
  );
  if (factors.length === 0) return [];
  const names: string[] = factors.map((factor: Obj) => factor['name']);
  const levelLists: any[][] = factors.map((factor: Obj) => factor['levels']);
  const total = levelLists.reduce((acc, levels) => acc * levels.length, 1);
  if (total > _MAX_PARAM_COMBINATIONS) {
    throw new ValueError(`参数组合数 ${total} 超过上限 ${_MAX_PARAM_COMBINATIONS}，请拆分参数模型。`);
  }
  const constraints = pyOr(source['constraints'], []);
  const valid: any[][] = [];
  for (const combination of product(levelLists)) {
    const values: Obj = {};
    names.forEach((name, index) => {
      values[name] = combination[index];
    });
    if (_parameter_combo_excluded(values, constraints)) continue;
    valid.push(combination);
  }
  if (valid.length === 0) return [];

  let t = typeof strength === 'number' && Number.isInteger(strength) ? strength : 2;
  t = Math.max(1, Math.min(t, names.length));
  let selected: number[];
  if (t >= names.length) {
    selected = valid.map((_item, index) => index);
  } else {
    const indexCombos = combinations(names.length, t);
    const comboKeys: Set<string>[] = [];
    const uncovered = new Set<string>();
    for (const combination of valid) {
      const keys = new Set<string>();
      for (const indexes of indexCombos) {
        const key = indexes
          .map((index) => `${names[index]}\u0000${_canonical_value(combination[index])}`)
          .join('\u0001');
        keys.add(key);
      }
      comboKeys.push(keys);
      for (const key of keys) uncovered.add(key);
    }
    selected = [];
    const remaining = new Set(valid.map((_item, index) => index));
    while (uncovered.size > 0) {
      let best: number | null = null;
      let bestCover = new Set<string>();
      for (const index of [...remaining].sort((a, b) => a - b)) {
        const cover = new Set<string>();
        for (const key of comboKeys[index]) {
          if (uncovered.has(key)) cover.add(key);
        }
        if (cover.size > bestCover.size) {
          best = index;
          bestCover = cover;
        }
      }
      if (best === null || bestCover.size === 0) break;
      selected.push(best);
      remaining.delete(best);
      for (const key of bestCover) uncovered.delete(key);
    }
    selected.sort((a, b) => a - b);
  }

  return selected.map((combinationIndex, outputIndex) => {
    const values: Obj = {};
    names.forEach((name, index) => {
      values[name] = valid[combinationIndex][index];
    });
    return { index: outputIndex, values };
  });
}

export function covered_tuples(cases: any[], tuples: any[]): Set<number> {
  const covered = new Set<number>();
  const tupleList = (tuples ?? []).filter(isDict);
  for (const testCase of cases ?? []) {
    if (!isDict(testCase)) continue;
    const testData = testCase['test_data'];
    if (!isDict(testData)) continue;
    tupleList.forEach((item, position) => {
      const values = item['values'];
      if (!isDict(values) || Object.keys(values).length === 0) return;
      if (
        Object.entries(values).every(
          ([key, expected]) => key in testData && _value_equal(testData[key], expected),
        )
      ) {
        const index = item['index'];
        covered.add(typeof index === 'number' && Number.isInteger(index) ? index : position);
      }
    });
  }
  return covered;
}

export function _generate_data_parameter(artifacts: Obj, dimension: Obj): Obj[] {
  const parameters = extract_parameters(artifacts);
  const factors = pyOr(parameters['factors'], []);
  const model = parameters['model'];
  const modelId = pyOr(parameters['model_id'], 'parameters');
  const sourceRefs = pyOr(parameters['source_refs'], _stable_source_refs('data:PARAM'));

  if (factors.length === 0) {
    return [_make_raw({
      family: 'data',
      dimension,
      coverageItem: 'param_tuple',
      target: { type: 'parameter_model', id: modelId },
      sourceRefs,
      status: 'pending',
      question: '存在参数模型信号但缺少可选水平（levels/enum），无法生成参数组合覆盖义务。',
    })];
  }

  if (model === null) {
    return [_make_raw({
      family: 'data',
      dimension,
      coverageItem: 'PARAM-MODEL-MISSING',
      target: { type: 'parameters', id: 'parameters' },
      sourceRefs,
      status: 'pending',
      question: '存在多个参数因子但缺少 parameter_model 模型，请补充参数模型后再生成组合覆盖义务。',
    })];
  }

  let tuples: Obj[];
  try {
    tuples = generate_tuples(parameters, parameters['strength'] ?? 2);
  } catch (error) {
    if (!(error instanceof ValueError)) throw error;
    return [_make_raw({
      family: 'data',
      dimension,
      coverageItem: 'param_tuple',
      target: { type: 'parameter_model', id: modelId },
      sourceRefs,
      status: 'pending',
      question: error.message,
    })];
  }

  const pendingSource = _is_pending(model);
  const obligations: Obj[] = [];
  for (const item of tuples) {
    const target = {
      type: 'parameter_model',
      id: modelId,
      tuple: item['index'],
    };
    obligations.push(_make_raw({
      family: 'data',
      dimension,
      coverageItem: `tuple:${item['index']}`,
      target,
      sourceRefs,
      status: pendingSource ? 'pending' : 'uncovered',
      expectedValues: { parameter_values: item['values'] },
      question: pendingSource ? _pending_question(modelId) : null,
    }));
  }
  if (obligations.length === 0) {
    return [_make_raw({
      family: 'data',
      dimension,
      coverageItem: 'param_tuple',
      target: { type: 'parameter_model', id: modelId },
      sourceRefs,
      status: 'pending',
      question: '所有参数组合均被约束排除，无法生成组合覆盖义务。',
    })];
  }
  return obligations;
}

export type Generator = (artifacts: Obj, dimension: Obj, itemsForTier: (target: Obj) => Obj[]) => Obj[];

export const GENERATORS: Record<string, Generator> = {
  requirement: _generate_requirement,
  functional: _generate_functional,
  boundary: _generate_boundary,
  exception: _generate_exception,
  decision: _generate_decision,
  state: _generate_state,
  permission: _generate_permission,
  data: _generate_data,
  interface: _generate_interface,
  quality: _generate_quality,
  security: _generate_security,
  time: _generate_time,
  i18n: _generate_i18n,
};

export function derive_obligations(
  artifacts: any,
  catalog: Obj,
  options: { tier_override?: string | null } = {},
): Obj[] {
  const tierOverride = options.tier_override ?? null;
  if (tierOverride !== null && !(tierOverride in TIER_RANK)) {
    throw new ValueError(`非法风险层 ${pyRepr(tierOverride)}`);
  }
  load_catalog_dict(catalog);
  const sourceArtifacts = isDict(artifacts) ? artifacts : {};

  const tierFor = (target: Obj): string => {
    if (tierOverride !== null) return tierOverride;
    return determine_tier(sourceArtifacts, target, { includeRisk: true });
  };

  const obligations: Obj[] = [];
  const seen = new Set<string>();
  for (const family of pyOr(catalog['families'], [])) {
    const familyId = isDict(family) ? family['id'] : null;
    const generator = GENERATORS[familyId];
    if (generator === undefined) {
      throw new ValueError(`未注册 family ${pyRepr(familyId)} 的生成器`);
    }
    for (const dimension of pyOr(family['dimensions'], [])) {
      if (!isDict(dimension)) continue;
      const appliesWhen = dimension['applies_when'];
      // 谓词是目录级的，用空目标求值以覆盖所有来源实例。
      if (!evaluate_predicate(appliesWhen, sourceArtifacts, {})) continue;

      const currentDimension = dimension;
      const itemsForTier = (target: Obj): Obj[] =>
        _items_for_tier(currentDimension, tierFor(target));

      for (const raw of generator(sourceArtifacts, currentDimension, itemsForTier)) {
        const riskLevel = tierFor(raw['target']);
        const obligation = _finalize_obligation(raw, currentDimension, riskLevel);
        const obligationId = obligation['obligation_id'];
        if (seen.has(obligationId)) continue;
        seen.add(obligationId);
        obligations.push(obligation);
      }
    }
  }

  const exclusions = scope_exclusions(sourceArtifacts);
  if (exclusions.length > 0) {
    for (const obligation of obligations) {
      if (!['uncovered', 'pending', 'point_covered', 'stale'].includes(pyStr(obligation['status']))) {
        continue;
      }
      const exclusion = matching_scope_exclusion(
        exclusions,
        pyStr(obligation['family']),
        pyStr(obligation['dimension_id']),
      );
      if (exclusion === null) continue;
      obligation['status'] = 'not_applicable_proposed';
      obligation['disposition'] = scope_exclusion_disposition(exclusion);
      delete obligation['question'];
    }
  }

  obligations.sort((left, right) => compareTuple(
    left['family'],
    typed_target_key(left['target']),
    left['dimension_id'],
    left['coverage_item'],
    right['family'],
    typed_target_key(right['target']),
    right['dimension_id'],
    right['coverage_item'],
  ));
  return obligations;
}

/**
 * 族级完整性诊断：某族的适用谓词为 true，却一条义务都没生成，通常意味着
 * 来源 IR 形状没落成（而不是不适用）。这不是“静默 0 条”，必须显式报告。
 */
export function coverage_family_diagnostics(
  artifacts: Obj,
  catalog: Obj,
  obligations: Obj[],
): Obj[] {
  const present = new Set(obligations.map((obligation) => pyStr(obligation['family'])));
  const exclusions = scope_exclusions(artifacts);
  const diagnostics: Obj[] = [];
  for (const family of pyIter(pyOr(catalog['families'], []))) {
    if (!isDict(family)) continue;
    const familyId = family['id'];
    if (typeof familyId !== 'string' || !familyId || present.has(familyId)) continue;
    const applicable: string[] = [];
    for (const dimension of _dicts(family['dimensions'])) {
      const dimensionId = pyStr(pyOr(dimension['id'], ''));
      if (matching_scope_exclusion(exclusions, familyId, dimensionId) !== null) continue;
      const predicate = dimension['applies_when'];
      let value = false;
      try {
        value = evaluate_predicate(pyStr(predicate), artifacts, {});
      } catch {
        value = false;
      }
      if (value) applicable.push(dimensionId);
    }
    if (applicable.length === 0) continue;
    diagnostics.push({
      severity: 'blocker',
      code: 'FAMILY_ZERO_OBLIGATIONS',
      family: familyId,
      dimensions: applicable,
      message:
        `${familyId} 的适用谓词为 true（${applicable.join(', ')}），` +
        '但生成 0 条义务；请检查来源 IR 结构化形状或生成器契约，' +
        '不要把它当作 N/A。',
    });
  }
  return diagnostics;
}

function compareTuple(...values: any[]): number {
  // values: left key parts then right key parts (4 + 4).
  for (let index = 0; index < values.length / 2; index += 1) {
    const left = values[index];
    const right = values[index + values.length / 2];
    if (left < right) return -1;
    if (left > right) return 1;
  }
  return 0;
}
