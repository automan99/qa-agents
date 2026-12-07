/** 带本地 $ref 解析的 JSON Schema 校验。 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import * as addFormatsModule from 'ajv-formats';
import type { ErrorObject } from 'ajv';
import { join } from 'node:path';

import { loadJson, pyRepr, ValueError } from './common.js';

const addFormats = (
  addFormatsModule as unknown as { default: (ajv: Ajv2020) => unknown }
).default;

export const ARTIFACT_SCHEMAS: Record<string, string> = {
  requirement_ir: 'requirement-ir.schema.json',
  business_rule_ir: 'business-rule-ir.schema.json',
  test_point_ir: 'test-point-ir.schema.json',
  test_case_ir: 'test-case-ir.schema.json',
  import_report_ir: 'import-report-ir.schema.json',
  legacy_mapping_ir: 'legacy-mapping-ir.schema.json',
  review_report: 'review-report.schema.json',
  conflict_ir: 'conflict-ir.schema.json',
  requirement_quality_report: 'requirement-quality-report.schema.json',
  traceability: 'traceability.schema.json',
  strategy_ir: 'strategy-ir.schema.json',
  test_model_ir: 'test-model-ir.schema.json',
  risk_ir: 'risk-ir.schema.json',
  experience_context: 'experience-context.schema.json',
  document_diff_ir: 'document-diff-ir.schema.json',
  change_ir: 'change-ir.schema.json',
  impact_ir: 'impact-ir.schema.json',
  change_set: 'change-set.schema.json',
  regression_report: 'regression-report.schema.json',
  unaffected_verification: 'unaffected-verification.schema.json',
  document_ir: 'document-ir.schema.json',
  interface_ir: 'interface-ir.schema.json',
  method_selection: 'method-selection.schema.json',
  coverage_obligation_ir: 'coverage-obligation-ir.schema.json',
  coverage_disposition_ir: 'coverage-disposition-ir.schema.json',
  coverage_waiver: 'coverage-waiver.schema.json',
  coverage_metrics: 'coverage-metrics.schema.json',
  review_obligations: 'review-obligations.schema.json',
  review_input_manifest: 'review-input-manifest.schema.json',
  automation_design_ir: 'automation-design-ir.schema.json',
  keyword_ir: 'keyword-ir.schema.json',
  automation_plan_ir: 'automation-plan-ir.schema.json',
  automation_plan_incremental_ir:
    'automation-plan-incremental-ir.schema.json',
  code_manifest: 'code-manifest.schema.json',
  code_validation_report: 'code-validation-report.schema.json',
  execution_report_ir: 'execution-report-ir.schema.json',
  preflight_report_ir: 'preflight-report-ir.schema.json',
  automation_review_report: 'automation-review-report.schema.json',
  flake_report_ir: 'flake-report-ir.schema.json',
  automation_change_set: 'automation-change-set.schema.json',
  automation_coverage_ir: 'automation-coverage-ir.schema.json',
  publish_record: 'publish-record.schema.json',
  automation_baseline_manifest: 'automation-baseline-manifest.schema.json',
  agent_envelope: 'agent-envelope.schema.json',
  environment_profile_ir: 'environment-profile-ir.schema.json',
  case_set_manifest: 'case-set-manifest.schema.json',
};

type SchemaNode = unknown;

/** 解析本地文件 $ref，使 schema 可以拆分而无需注册表。 */
function resolveRefs(node: SchemaNode, schemasDir: string): SchemaNode {
  if (Array.isArray(node)) {
    return node.map((item) => resolveRefs(item, schemasDir));
  }
  if (typeof node === 'object' && node !== null) {
    const record = node as Record<string, unknown>;
    const ref = record['$ref'];
    if (typeof ref === 'string' && ref && !ref.startsWith('#')) {
      const target = loadJson(join(schemasDir, ref));
      const resolved = resolveRefs(target, schemasDir);
      const extra: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(record)) {
        if (key !== '$ref') extra[key] = value;
      }
      if (Object.keys(extra).length === 0) return resolved;
      if (typeof resolved !== 'object' || resolved === null || Array.isArray(resolved)) {
        throw new ValueError(`无法合并 $ref 附加字段：${ref}`);
      }
      return { ...(resolved as Record<string, unknown>), ...extra };
    }
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) {
      result[key] = resolveRefs(value, schemasDir);
    }
    return result;
  }
  return node;
}

function pyString(value: unknown): string {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  return String(value);
}

function decodePointer(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** 依据 schemaPath（如 `#/properties/a/type`）找到关键字所在的父节点。 */
function parentSchemaAt(schema: unknown, schemaPath: string): unknown {
  if (!schemaPath.startsWith('#/')) return undefined;
  const parts = schemaPath
    .slice(2)
    .split('/')
    .map((part) => decodePointer(part));
  let node: unknown = schema;
  for (const part of parts.slice(0, -1)) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function messageFor(error: ErrorObject, schema: unknown): string {
  const keyword = error.keyword;
  const params = error.params as Record<string, unknown>;
  switch (keyword) {
    case 'required': {
      const parent = parentSchemaAt(schema, error.schemaPath);
      const required =
        typeof parent === 'object' && parent !== null
          ? (parent as Record<string, unknown>)['required']
          : undefined;
      const list = Array.isArray(required)
        ? required
        : [params['missingProperty']];
      return `缺少必填字段：${list.map((item) => pyString(item)).join('、')}`;
    }
    case 'type':
      return `类型应为 ${pyRepr(params['type'])}`;
    case 'enum':
      return `取值必须是以下之一：${(Array.isArray(params['allowedValues'])
        ? params['allowedValues']
        : []
      )
        .map((item) => pyString(item))
        .join('、')}`;
    case 'const':
      return `取值必须为 ${pyRepr(params['allowedValue'])}`;
    case 'pattern':
      return `格式不匹配：${pyString(params['pattern'])}`;
    case 'minLength':
      return `长度不能少于 ${pyString(params['limit'])}`;
    case 'minItems':
      return `元素数量不能少于 ${pyString(params['limit'])}`;
    case 'minimum':
      return `不能小于 ${pyString(params['limit'])}`;
    case 'maximum':
      return `不能大于 ${pyString(params['limit'])}`;
    case 'additionalProperties':
      return '存在不允许的额外字段';
    case 'anyOf':
    case 'oneOf':
    case 'allOf':
      return '不满足组合约束';
    default:
      return error.message ?? keyword;
  }
}

function pathSegments(instancePath: string): string[] {
  if (!instancePath) return [];
  return instancePath.split('/').slice(1);
}

function compareSegments(a: string[], b: string[]): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    if (a[index] < b[index]) return -1;
    if (a[index] > b[index]) return 1;
  }
  return a.length - b.length;
}

export function validateArtifact(
  data: unknown,
  schemaPath: string,
  schemasDir: string,
): string[] {
  const schema = resolveRefs(loadJson(schemaPath), schemasDir);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  const validate = ajv.compile(schema as object);
  if (validate(data)) return [];

  const errors = [...(validate.errors ?? [])];
  // Python 的 jsonschema 在 `required` 上会为每个缺失字段各报一条错误，
  // 且每条消息都列出完整的 required 列表。AJV 同样逐字段报错，因此这里
  // 不做去重，只按绝对路径稳定排序（并列时保留 AJV 的原始顺序）。
  const decorated = errors.map((error, index) => ({
    error,
    segments: pathSegments(error.instancePath),
    index,
  }));
  decorated.sort(
    (a, b) => compareSegments(a.segments, b.segments) || a.index - b.index,
  );

  const results: string[] = [];
  for (const { error } of decorated) {
    const path = error.instancePath
      ? error.instancePath.replace(/^\//, '')
      : '$';
    results.push(`${path}：${messageFor(error, schema)}`);
  }
  return results;
}

export function schemaForArtifact(
  artifactType: string,
  schemasDir: string,
): string {
  const name = ARTIFACT_SCHEMAS[artifactType];
  if (name === undefined) {
    throw new ValueError(`未知的 artifact_type：${artifactType}`);
  }
  return join(schemasDir, name);
}
