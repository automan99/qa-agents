import { useQuery } from '@tanstack/react-query';
import { getSettings } from '../../api/endpoints';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Spinner } from '../../ui/Spinner';

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载控制台设置失败';
}

export function SettingsPage() {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['settings'],
    queryFn: getSettings,
  });

  return (
    <div>
      <PageHeader
        title="设置"
        description="控制台后端配置。访问令牌只显示配置状态，不会展示具体值。"
      />

      {isPending ? <Spinner /> : null}

      {error ? (
        <ErrorState message={errorMessage(error)} retry={() => void refetch()} />
      ) : null}

      {data ? (
        <Card title="控制台配置">
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-xs text-[var(--text-muted)]">根目录</dt>
              <dd className="mt-0.5 break-all font-mono text-sm">
                {data.root || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">
                允许的根目录
              </dt>
              <dd className="mt-0.5 text-sm">
                {data.allowedRoots.length === 0 ? (
                  '—'
                ) : (
                  <ul className="space-y-0.5">
                    {data.allowedRoots.map((root) => (
                      <li key={root} className="break-all font-mono">
                        {root}
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">
                Python 解释器
              </dt>
              <dd className="mt-0.5 break-all font-mono text-sm">
                {data.pythonBin || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">监听地址</dt>
              <dd className="mt-0.5 font-mono text-sm">
                {data.host}:{data.port}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">访问令牌</dt>
              <dd className="mt-0.5 text-sm">
                <Badge tone={data.tokenSet ? 'success' : 'warning'}>
                  {data.tokenSet ? '已配置' : '未配置'}
                </Badge>
              </dd>
            </div>
          </dl>
        </Card>
      ) : null}
    </div>
  );
}
