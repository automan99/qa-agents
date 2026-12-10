import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getAuthMe, getProductOverview, getSettings } from '../../api/endpoints';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { WorkspaceHitlDrawer } from './WorkspaceHitlDrawer';

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载控制台设置失败';
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('zh-CN', { hour12: false });
}

function Field({
  label,
  value,
  mono = true,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div>
      <dt className="text-xs text-[var(--text-muted)]">{label}</dt>
      <dd
        className={`mt-0.5 break-all text-sm ${mono ? 'font-mono' : ''}`}
      >
        {value || '—'}
      </dd>
    </div>
  );
}

export function SettingsPage() {
  const [hitlOpen, setHitlOpen] = useState(false);
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: getSettings,
  });
  const overview = useQuery({
    queryKey: ['product-overview'],
    queryFn: getProductOverview,
  });
  const auth = useQuery({ queryKey: ['auth-me'], queryFn: getAuthMe });

  if (settings.isPending) {
    return <Spinner />;
  }
  if (settings.isError) {
    return (
      <ErrorState
        message={errorMessage(settings.error)}
        retry={() => {
          void settings.refetch();
        }}
      />
    );
  }
  const data = settings.data;
  if (!data) {
    return null;
  }
  const git = overview.data;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="设置"
        description="控制台后端配置。访问令牌只显示配置状态，不会展示具体值。"
      />

      <Card title="人工评审（HITL）">
        <p className="text-sm text-[var(--text-muted)]">
          停点策略作用于整个工作空间，保存后只影响之后新建的运行；当前运行使用创建时的快照。
        </p>
        <div className="mt-3">
          <Button variant="secondary" onClick={() => setHitlOpen(true)}>
            配置空间默认
          </Button>
        </div>
      </Card>

      <Card title="工作区">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Field label="产品根" value={data.productRoot} />
          <Field label=".atd 运行目录" value={data.root} />
          <Field label="插件根" value={data.pluginRoot} />
          <Field label="规则根" value={data.rulesRoot} />
          <Field label="规则覆盖层" value={data.rulesOverlay} />
          <div className="sm:col-span-2">
            <dt className="text-xs text-[var(--text-muted)]">产品目录</dt>
            <dd className="mt-1 flex flex-wrap gap-1.5">
              {Object.entries(data.productDirs).map(([key, dir]) => (
                <Badge key={key}>{dir}/</Badge>
              ))}
            </dd>
          </div>
        </dl>
      </Card>

      <Card title="登录与身份">
        <dl className="grid gap-4 sm:grid-cols-3">
          <Field
            label="认证模式"
            value={data.authMode === 'oauth' ? 'TP OAuth' : '本地 token'}
            mono={false}
          />
          <Field label="公开地址" value={data.publicUrl ?? '—'} />
          <Field
            label="当前用户"
            value={auth.data?.user?.name ?? '—'}
            mono={false}
          />
        </dl>
      </Card>

      <Card title="git">
        {overview.isPending ? (
          <Spinner label="加载 git 状态" />
        ) : git ? (
          <dl className="grid gap-4 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-[var(--text-muted)]">分支</dt>
              <dd className="mt-0.5 text-sm">
                {git.gitAvailable ? git.branch ?? '未知' : '不可用'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">最近提交</dt>
              <dd className="mt-0.5 break-all text-sm">
                {git.lastCommit
                  ? `${git.lastCommit.shortSha} · ${git.lastCommit.subject} · ${formatTime(git.lastCommit.at)}`
                  : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">
                未提交文件
              </dt>
              <dd className="mt-0.5 text-sm">
                {git.gitAvailable ? git.uncommittedCount : '不可用'}
              </dd>
            </div>
          </dl>
        ) : (
          <ErrorState
            message={errorMessage(overview.error)}
            retry={() => {
              void overview.refetch();
            }}
          />
        )}
      </Card>

      <Card title="本地访问">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Field
            label="监听地址"
            value={`${data.host}:${data.port}`}
            mono={false}
          />
          <Field label="Node 运行时" value={data.nodeBin} />
          <div>
            <dt className="text-xs text-[var(--text-muted)]">访问令牌</dt>
            <dd className="mt-0.5 text-sm">
              <Badge tone={data.tokenSet ? 'success' : 'warning'}>
                {data.tokenSet ? '已配置' : '未配置'}
              </Badge>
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
                <Paginated
                  items={data.allowedRoots}
                  renderItems={(pageItems) => (
                    <ul className="space-y-0.5">
                      {pageItems.map((root) => (
                        <li key={root} className="break-all font-mono">
                          {root}
                        </li>
                      ))}
                    </ul>
                  )}
                />
              )}
            </dd>
          </div>
        </dl>
      </Card>

      <Card title="诊断">
        <ul className="flex flex-col gap-2 text-[13px]">
          <li>
            产品根：
            {git ? (git.gitAvailable ? '正常' : 'git 不可用或产品根不是仓库') : '未知'}
          </li>
          <li>插件根：{data.pluginRoot ? '正常' : '缺失'}</li>
          <li>规则根：{data.rulesRoot ? '正常' : '缺失'}</li>
        </ul>
      </Card>

      <WorkspaceHitlDrawer
        open={hitlOpen}
        onClose={() => setHitlOpen(false)}
      />
    </div>
  );
}
