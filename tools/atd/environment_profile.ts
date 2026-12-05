/**
 * 环境配置 IR：导入、校验与规范化。
 *
 * 本模块实现 E3.5 的 environment-profile-ir。IR 只允许凭据引用
 * （`secret_refs` / `token_ref`），任何明文秘密都会在写入前被拒绝。
 */
import { readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

import {
  canonicalJson,
  isDict,
  pyRepr,
  sha256File,
  sha256Text,
  utcNow,
  ValueError,
  writeJsonAtomic,
} from './common.js';
import { SECRET_PATTERNS, type RedactionPattern } from './redaction.js';

export interface ImportEnvironmentProfileOptions {
  runDir: string;
  projectId: string;
  taskId?: string;
  /** YAML 或 JSON 环境配置文件。 */
  file: string;
  /** 是否写入产物；默认 true。 */
  apply?: boolean;
}

export interface ImportEnvironmentProfileResult {
  profilePath: string;
  profile: Record<string, unknown>;
}

const ARTIFACT_TYPE = 'environment_profile_ir';
const SCHEMA_VERSION = '1.0';
const ARTIFACT_RELATIVE_PATH = join('artifacts', 'environment-profile-ir.json');

const CAPABILITIES = new Set(['common', 'browser', 'mcp', 'desktop']);
const REDACTION_MODES = new Set(['none', 'secrets', 'pii', 'all']);

/** 变量名疑似秘密的保守判断；敏感值必须改为 `secret_refs`。 */
const SECRET_KEY_RE =
  /(password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)/i;

/**
 * `SECRET_PATTERNS` 没有覆盖常见的 `sk-...` 形式，这里补充一条值检测。
 * 错误消息只记录模式名和路径，绝不回显值。
 */
const EXTRA_SECRET_VALUE_PATTERNS: RedactionPattern[] = [
  ['api_key_prefix', /\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED:api_key]'],
];

function compareStable(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function matchingSecretPattern(value: string): string | null {
  for (const [name, pattern] of [
    ...SECRET_PATTERNS,
    ...EXTRA_SECRET_VALUE_PATTERNS,
  ]) {
    // 全局正则的 lastIndex 会跨调用残留，每次用等价的新实例。
    const fresh = new RegExp(pattern.source, pattern.flags);
    if (fresh.test(value)) return name;
  }
  return null;
}

function validateSecretName(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(`${path}：必须是非空的凭据引用名`);
    return;
  }
  if (/\s/.test(value)) {
    errors.push(`${path}：凭据引用名不能包含空白`);
    return;
  }
  if (/[=:]/.test(value)) {
    errors.push(`${path}：凭据引用名不能包含赋值符（= 或 :）`);
    return;
  }
  const pattern = matchingSecretPattern(value);
  if (pattern) {
    errors.push(`${path}：凭据引用名不能是秘密值（匹配模式 ${pattern}）`);
  }
}

function validateVariableValue(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (typeof value === 'string') {
    const pattern = matchingSecretPattern(value);
    if (pattern) {
      errors.push(`${path}：值匹配秘密模式（${pattern}），敏感值请改用 secret_refs`);
    }
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return;
  errors.push(`${path}：值必须是字符串、数字或布尔值`);
}

function validateHttpUrl(
  value: unknown,
  path: string,
  errors: string[],
): void {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(`${path}：必须是绝对的 http(s) URL`);
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    errors.push(`${path}：必须是绝对的 http(s) URL`);
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    errors.push(`${path}：必须是绝对的 http(s) URL`);
    return;
  }
  if (!parsed.hostname) {
    errors.push(`${path}：必须是绝对的 http(s) URL`);
    return;
  }
  if (parsed.username || parsed.password) {
    errors.push(`${path}：URL 不能内嵌凭据`);
  }
}

function validateTestbeds(
  value: unknown,
  envTypes: Set<string>,
  errors: string[],
): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    errors.push('testbeds：必须是数组');
    return;
  }
  value.forEach((entry, index) => {
    const base = `testbeds[${index}]`;
    if (!isDict(entry)) {
      errors.push(`${base}：必须是对象`);
      return;
    }

    const name = entry['name'];
    if (typeof name !== 'string' || name.trim() === '') {
      errors.push(`${base}.name：必须是非空字符串`);
    }

    const envType = entry['env_type'];
    if (typeof envType !== 'string' || envType.trim() === '') {
      errors.push(`${base}.env_type：必须是非空字符串`);
    } else if (envTypes.size > 0 && !envTypes.has(envType)) {
      errors.push(`${base}.env_type：未知的环境类型 ${pyRepr(envType)}`);
    }

    const variables = entry['variables'];
    if (variables !== undefined) {
      if (!isDict(variables)) {
        errors.push(`${base}.variables：必须是对象`);
      } else {
        for (const [key, variable] of Object.entries(variables)) {
          const path = `${base}.variables.${key}`;
          if (key.trim() === '') {
            errors.push(`${base}.variables：变量名不能为空`);
            continue;
          }
          if (SECRET_KEY_RE.test(key)) {
            errors.push(`${path}：变量名疑似秘密，敏感值请改用 secret_refs`);
          }
          validateVariableValue(variable, path, errors);
        }
      }
    }

    const secretRefs = entry['secret_refs'];
    if (secretRefs !== undefined) {
      if (!Array.isArray(secretRefs)) {
        errors.push(`${base}.secret_refs：必须是数组`);
      } else {
        secretRefs.forEach((ref, refIndex) => {
          validateSecretName(ref, `${base}.secret_refs[${refIndex}]`, errors);
        });
      }
    }

    const capabilities = entry['capabilities'];
    if (capabilities !== undefined) {
      if (!Array.isArray(capabilities)) {
        errors.push(`${base}.capabilities：必须是数组`);
      } else {
        capabilities.forEach((capability, capIndex) => {
          if (
            typeof capability !== 'string' ||
            !CAPABILITIES.has(capability)
          ) {
            errors.push(
              `${base}.capabilities[${capIndex}]：未知的能力 ${pyRepr(capability)}`,
            );
          }
        });
      }
    }
  });
}

function validateExecutors(value: unknown, errors: string[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    errors.push('executors：必须是数组');
    return;
  }
  value.forEach((entry, index) => {
    const base = `executors[${index}]`;
    if (!isDict(entry)) {
      errors.push(`${base}：必须是对象`);
      return;
    }

    const name = entry['name'];
    if (typeof name !== 'string' || name.trim() === '') {
      errors.push(`${base}.name：必须是非空字符串`);
    }

    validateHttpUrl(entry['http_base_url'], `${base}.http_base_url`, errors);

    const tokenRef = entry['token_ref'];
    if (tokenRef !== undefined && tokenRef !== null) {
      validateSecretName(tokenRef, `${base}.token_ref`, errors);
    }

    const headless = entry['headless'];
    if (
      headless !== undefined &&
      headless !== null &&
      typeof headless !== 'boolean'
    ) {
      errors.push(`${base}.headless：必须是布尔值`);
    }
  });
}

function validateMcpEndpoints(value: unknown, errors: string[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    errors.push('mcp_endpoints：必须是数组');
    return;
  }
  value.forEach((endpoint, index) => {
    validateHttpUrl(endpoint, `mcp_endpoints[${index}]`, errors);
  });
}

function validateRedaction(value: unknown, errors: string[]): void {
  if (value === undefined) return;
  if (!isDict(value)) {
    errors.push('redaction：必须是对象');
    return;
  }
  const mode = value['mode'];
  if (mode !== undefined && (typeof mode !== 'string' || !REDACTION_MODES.has(mode))) {
    errors.push('redaction.mode：必须为 none、secrets、pii 或 all 之一');
  }
}

/** 校验形状与秘密约束；返回人类可读错误，空数组表示有效。 */
export function validateEnvironmentProfile(profile: unknown): string[] {
  if (!isDict(profile)) {
    return ['profile：环境配置必须是 JSON/YAML 对象'];
  }

  const errors: string[] = [];

  const artifactType = profile['artifact_type'];
  if (artifactType !== undefined && artifactType !== ARTIFACT_TYPE) {
    errors.push(`artifact_type：必须为 ${ARTIFACT_TYPE}`);
  }

  const envTypes = new Set<string>();
  const rawEnvTypes = profile['env_types'];
  if (!Array.isArray(rawEnvTypes) || rawEnvTypes.length === 0) {
    errors.push('env_types：必须是非空数组');
  } else {
    rawEnvTypes.forEach((item, index) => {
      if (typeof item !== 'string' || item.trim() === '') {
        errors.push(`env_types[${index}]：必须是非空字符串`);
        return;
      }
      if (envTypes.has(item)) {
        errors.push(`env_types[${index}]：重复的环境类型 ${pyRepr(item)}`);
        return;
      }
      envTypes.add(item);
    });
  }

  const defaultType = profile['default_env_type'];
  if (typeof defaultType !== 'string' || defaultType.trim() === '') {
    errors.push('default_env_type：必须是非空字符串');
  } else if (envTypes.size > 0 && !envTypes.has(defaultType)) {
    errors.push(
      `default_env_type：必须包含在 env_types 中：${pyRepr(defaultType)}`,
    );
  }

  validateTestbeds(profile['testbeds'], envTypes, errors);
  validateExecutors(profile['executors'], errors);
  validateMcpEndpoints(profile['mcp_endpoints'], errors);
  validateRedaction(profile['redaction'], errors);

  return errors;
}

interface NormalizedProfile {
  env_types: string[];
  default_env_type: string;
  testbeds: Array<Record<string, unknown>>;
  executors: Array<Record<string, unknown>>;
  mcp_endpoints: string[];
  redaction: { mode: string };
}

function normalizeVariables(value: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (!isDict(value)) return result;
  for (const key of Object.keys(value).sort(compareStable)) {
    result[key] = value[key];
  }
  return result;
}

function normalizeProfile(profile: Record<string, unknown>): NormalizedProfile {
  const envTypes = [...(profile['env_types'] as string[])].sort(compareStable);
  const defaultEnvType = profile['default_env_type'] as string;

  const rawTestbeds = Array.isArray(profile['testbeds'])
    ? (profile['testbeds'] as Array<Record<string, unknown>>)
    : [];
  const testbeds = rawTestbeds.map((testbed) => ({
    name: testbed['name'] as string,
    env_type: testbed['env_type'] as string,
    variables: normalizeVariables(testbed['variables']),
    secret_refs: [...((testbed['secret_refs'] as string[] | undefined) ?? [])].sort(
      compareStable,
    ),
    capabilities: [
      ...new Set((testbed['capabilities'] as string[] | undefined) ?? []),
    ].sort(compareStable),
  }));
  testbeds.sort((left, right) =>
    compareStable(canonicalJson(left), canonicalJson(right)),
  );

  const rawExecutors = Array.isArray(profile['executors'])
    ? (profile['executors'] as Array<Record<string, unknown>>)
    : [];
  const executors = rawExecutors.map((executor) => ({
    name: executor['name'] as string,
    http_base_url: executor['http_base_url'] as string,
    token_ref: (executor['token_ref'] as string | null | undefined) ?? null,
    headless: (executor['headless'] as boolean | null | undefined) ?? false,
  }));
  executors.sort((left, right) =>
    compareStable(canonicalJson(left), canonicalJson(right)),
  );

  const mcpEndpoints = [
    ...((profile['mcp_endpoints'] as string[] | undefined) ?? []),
  ].sort(compareStable);

  const redaction = isDict(profile['redaction'])
    ? profile['redaction']
    : undefined;
  const mode =
    redaction && typeof redaction['mode'] === 'string'
      ? redaction['mode']
      : 'secrets';

  return {
    env_types: envTypes,
    default_env_type: defaultEnvType,
    testbeds,
    executors,
    mcp_endpoints: mcpEndpoints,
    redaction: { mode },
  };
}

type ProfileFormat = 'json' | 'yaml';

function detectFormat(file: string, text: string): ProfileFormat {
  const extension = extname(file).toLowerCase();
  if (extension === '.json') return 'json';
  if (extension === '.yaml' || extension === '.yml') return 'yaml';
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  return trimmed.startsWith('{') || trimmed.startsWith('[') ? 'json' : 'yaml';
}

function parseProfileFile(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new ValueError(
      `无法读取环境配置 ${file}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const format = detectFormat(file, text);
  try {
    return format === 'json'
      ? JSON.parse(text.replace(/^\uFEFF/, ''))
      : parseYaml(text);
  } catch (error) {
    throw new ValueError(
      `无法解析环境配置 ${file}（${format}）：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/**
 * 读取并校验环境配置，规范化后写入 `<runDir>/artifacts/environment-profile-ir.json`。
 *
 * 明文秘密、非法能力、相对 URL 等都会以 `ValueError` 抛出；错误只给出路径，
 * 不回显值。`apply: false` 时只计算、不写盘。
 */
export function importEnvironmentProfile(
  options: ImportEnvironmentProfileOptions,
): ImportEnvironmentProfileResult {
  const file = options.file;
  if (typeof file !== 'string' || file.trim() === '') {
    throw new ValueError('环境配置路径不能为空');
  }
  if (typeof options.projectId !== 'string' || options.projectId.trim() === '') {
    throw new ValueError('projectId 不能为空');
  }

  const data = parseProfileFile(file);
  const errors = validateEnvironmentProfile(data);
  if (errors.length > 0) {
    throw new ValueError(errors.join('；'));
  }

  const normalized = normalizeProfile(data as Record<string, unknown>);
  const envFingerprint = sha256Text(
    canonicalJson({
      env_types: normalized.env_types,
      testbeds: normalized.testbeds,
      executors: normalized.executors,
      mcp_endpoints: normalized.mcp_endpoints,
    }),
  );

  const sourceRefs = [
    {
      artifact_type: 'environment_profile_source',
      role: 'source',
      path: resolve(file),
      content_hash: sha256File(file),
    },
  ];

  const core: Record<string, unknown> = {
    artifact_type: ARTIFACT_TYPE,
    schema_version: SCHEMA_VERSION,
    project_id: options.projectId,
    task_id:
      options.taskId && options.taskId.trim() !== ''
        ? options.taskId
        : options.projectId,
    source_refs: sourceRefs,
    created_by: 'environment-profile',
    version: 1,
    status: 'draft',
    quality_status: 'pending',
    env_fingerprint: envFingerprint,
    env_types: normalized.env_types,
    default_env_type: normalized.default_env_type,
    testbeds: normalized.testbeds,
    executors: normalized.executors,
    mcp_endpoints: normalized.mcp_endpoints,
    redaction: normalized.redaction,
  };

  const coreHash = sha256Text(canonicalJson(core));
  const artifactId = `EPIR-${coreHash.slice(
    'sha256:'.length,
    'sha256:'.length + 12,
  )}`;
  const hashable: Record<string, unknown> = {
    artifact_id: artifactId,
    ...core,
  };
  const contentHash = sha256Text(canonicalJson(hashable));

  const profile: Record<string, unknown> = {
    ...hashable,
    created_at: utcNow(),
    content_hash: contentHash,
  };

  const profilePath = join(options.runDir, ARTIFACT_RELATIVE_PATH);
  if (options.apply !== false) {
    writeJsonAtomic(profilePath, profile);
  }

  return { profilePath, profile };
}
