import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { getArtifact } from '../../api/endpoints';
import { Badge } from '../../ui/Badge';
import type { BadgeTone } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage, asStringArray, textOrDash } from './format';
import type { ArtifactViewProps } from './RequirementsView';

const FILE = 'environment-profile-ir.json';

interface Testbed {
  name?: string;
  env_type?: string;
  variables?: Record<string, string | number | boolean>;
  secret_refs?: string[];
  capabilities?: string[];
}

interface Executor {
  name?: string;
  http_base_url?: string;
  token_ref?: string | null;
  headless?: boolean;
}

interface EnvironmentProfileIr {
  artifact_type?: string;
  env_fingerprint?: string;
  env_types?: string[];
  default_env_type?: string;
  testbeds?: Testbed[];
  executors?: Executor[];
  mcp_endpoints?: string[];
  redaction?: { mode?: string };
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 ||
      error.code === 'not_found' ||
      error.code === 'artifact_not_found')
  );
}

function redactionTone(mode: string | undefined): BadgeTone {
  switch ((mode ?? '').toLowerCase()) {
    case 'all':
      return 'success';
    case 'secrets':
    case 'pii':
      return 'accent';
    case 'none':
      return 'danger';
    default:
      return 'neutral';
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function variableKeys(testbed: Testbed): string[] {
  return Object.keys(asRecord(testbed.variables)).sort();
}

function BadgeList({
  values,
  tone = 'neutral',
}: {
  values: string[];
  tone?: BadgeTone;
}) {
  if (values.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <span className="flex flex-wrap gap-1">
      {values.map((value) => (
        <Badge key={value} tone={tone}>
          {value}
        </Badge>
      ))}
    </span>
  );
}

function HeadCell({ children }: { children: ReactNode }) {
  return (
    <th
      scope="col"
      className="whitespace-nowrap px-4 py-3 font-medium tracking-[0.02em]"
    >
      {children}
    </th>
  );
}

function TableWrap({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="overflow-x-auto overflow-y-hidden rounded-[18px] border border-[var(--border)] bg-[var(--surface)]">
      <table aria-label={label} className="w-full text-[13px]">
        {children}
      </table>
    </div>
  );
}

export function EnvironmentProfileView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['environment-profile', projectId, runId],
    queryFn: () =>
      getArtifact<EnvironmentProfileIr>(projectId, runId, FILE),
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载环境 profile" />;
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return (
        <EmptyState
          title="该运行还没有环境 profile"
          description="环境 profile 产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '环境 profile 加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const profile = query.data?.data;
  if (!profile) {
    return (
      <EmptyState
        title="该运行还没有环境 profile"
        description="环境 profile 产物尚未生成。"
      />
    );
  }

  const envTypes = asStringArray(profile.env_types);
  const testbeds = Array.isArray(profile.testbeds) ? profile.testbeds : [];
  const executors = Array.isArray(profile.executors) ? profile.executors : [];
  const mcpEndpoints = asStringArray(profile.mcp_endpoints);
  const hasSecretRefs = testbeds.some(
    (testbed) => asStringArray(testbed.secret_refs).length > 0,
  );

  return (
    <div className="space-y-4">
      {hasSecretRefs ? (
        <div
          role="alert"
          className="rounded-[18px] border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-5 py-4"
        >
          <h3 className="text-[13.5px] font-semibold text-[var(--warning)]">
            凭据只以引用形式展示
          </h3>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--text)]">
            本页只展示 secret_refs 与 token_ref 的名称，不包含任何明文凭据值。
          </p>
        </div>
      ) : null}

      <Card
        title="环境 Profile"
        actions={<Badge tone="neutral">{testbeds.length} 个测试床</Badge>}
      >
        <dl className="grid gap-4 sm:grid-cols-3">
          <div>
            <dt className="text-xs font-semibold text-[var(--text-muted)]">
              环境指纹
            </dt>
            <dd className="mt-1 break-all font-mono text-xs">
              {textOrDash(profile.env_fingerprint)}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-semibold text-[var(--text-muted)]">
              默认环境类型
            </dt>
            <dd className="mt-1 text-sm">
              {textOrDash(profile.default_env_type)}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-semibold text-[var(--text-muted)]">
              脱敏模式
            </dt>
            <dd className="mt-1">
              <Badge tone={redactionTone(profile.redaction?.mode)}>
                {textOrDash(profile.redaction?.mode)}
              </Badge>
            </dd>
          </div>
        </dl>

        <div className="mt-4 border-t border-[var(--border)] pt-4">
          <p className="text-xs font-semibold text-[var(--text-muted)]">
            环境类型
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {envTypes.length > 0 ? (
              envTypes.map((envType) => (
                <Badge key={envType} tone="accent">
                  {envType}
                </Badge>
              ))
            ) : (
              <span className="text-[var(--text-muted)]">—</span>
            )}
          </div>
        </div>
      </Card>

      <Card title={`测试床（${testbeds.length}）`}>
        {testbeds.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">没有测试床。</p>
        ) : (
          <Paginated
            items={testbeds}
            renderItems={(pageItems) => (
              <TableWrap label="测试床">
                <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
                  <tr>
                    <HeadCell>名称</HeadCell>
                    <HeadCell>环境类型</HeadCell>
                    <HeadCell>能力</HeadCell>
                    <HeadCell>凭据引用</HeadCell>
                    <HeadCell>变量键</HeadCell>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((testbed, index) => {
                const keys = variableKeys(testbed);
                return (
                  <tr
                    key={`${testbed.name ?? 'testbed'}-${index}`}
                    className="border-t border-[var(--border)] align-top transition-colors hover:bg-[var(--surface-2)]"
                  >
                    <td className="px-4 py-3.5">
                      <span className="font-medium">
                        {textOrDash(testbed.name)}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <Badge tone="neutral">
                        {textOrDash(testbed.env_type)}
                      </Badge>
                    </td>
                    <td className="px-4 py-3.5">
                      <BadgeList
                        values={asStringArray(testbed.capabilities)}
                        tone="accent"
                      />
                    </td>
                    <td className="px-4 py-3.5">
                      <BadgeList
                        values={asStringArray(testbed.secret_refs)}
                        tone="warning"
                      />
                    </td>
                    <td className="px-4 py-3.5">
                      {keys.length === 0 ? (
                        <span className="text-[var(--text-muted)]">—</span>
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {keys.map((key) => (
                            <code
                              key={key}
                              className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[11px]"
                            >
                              {key}
                            </code>
                          ))}
                        </span>
                      )}
                    </td>
                  </tr>
                );
                  })}
                </tbody>
              </TableWrap>
            )}
          />
        )}
      </Card>

      <Card title={`执行器（${executors.length}）`}>
        {executors.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">没有执行器。</p>
        ) : (
          <Paginated
            items={executors}
            renderItems={(pageItems) => (
              <TableWrap label="执行器">
                <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
                  <tr>
                    <HeadCell>名称</HeadCell>
                    <HeadCell>基础地址</HeadCell>
                    <HeadCell>令牌引用</HeadCell>
                    <HeadCell>Headless</HeadCell>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((executor, index) => (
                <tr
                  key={`${executor.name ?? 'executor'}-${index}`}
                  className="border-t border-[var(--border)] align-top transition-colors hover:bg-[var(--surface-2)]"
                >
                  <td className="px-4 py-3.5">
                    <span className="font-medium">
                      {textOrDash(executor.name)}
                    </span>
                  </td>
                  <td className="px-4 py-3.5">
                    <span className="break-all font-mono text-xs">
                      {textOrDash(executor.http_base_url)}
                    </span>
                  </td>
                  <td className="px-4 py-3.5">
                    {typeof executor.token_ref === 'string' &&
                    executor.token_ref.trim() ? (
                      <Badge tone="warning">{executor.token_ref}</Badge>
                    ) : (
                      <span className="text-[var(--text-muted)]">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3.5">
                    <Badge tone={executor.headless ? 'success' : 'neutral'}>
                      {executor.headless ? '是' : '否'}
                    </Badge>
                  </td>
                </tr>
                  ))}
                </tbody>
              </TableWrap>
            )}
          />
        )}
      </Card>

      <Card title={`MCP 端点（${mcpEndpoints.length}）`}>
        {mcpEndpoints.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">没有 MCP 端点。</p>
        ) : (
          <Paginated
            items={mcpEndpoints}
            renderItems={(pageItems) => (
              <ul className="space-y-1">
                {pageItems.map((endpoint) => (
                  <li key={endpoint} className="break-all font-mono text-xs">
                    {endpoint}
                  </li>
                ))}
              </ul>
            )}
          />
        )}
      </Card>
    </div>
  );
}
