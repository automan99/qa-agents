import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getRuns } from '../../api/endpoints';
import type { RunListItem } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Spinner } from '../../ui/Spinner';
import { formatTime, statusLabel, statusTone } from './status';

function runDetailPath(run: RunListItem): string {
  return `/runs/${encodeURIComponent(run.projectId)}/${encodeURIComponent(run.runId)}`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return '加载运行列表失败';
}

export function RunListPage() {
  const [showNewRunHint, setShowNewRunHint] = useState(false);
  const query = useQuery({ queryKey: ['runs'], queryFn: getRuns });

  return (
    <div>
      <PageHeader
        title="运行列表"
        description="查看所有项目中的 ATD 设计与变更运行。"
        actions={
          <Button
            aria-expanded={showNewRunHint}
            onClick={() => setShowNewRunHint((open) => !open)}
          >
            新建运行
          </Button>
        }
      />

      {showNewRunHint ? (
        <p
          role="note"
          className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] px-4 py-3 text-sm text-[var(--text-muted)]"
        >
          运行由对话中的技能启动：在 Claude Code 或 DSH 中执行 design / change
          技能并指定项目路径，完成后运行会出现在此列表。
        </p>
      ) : null}

      {query.isLoading ? (
        <Spinner label="加载运行列表" />
      ) : query.isError ? (
        <ErrorState
          message={errorMessage(query.error)}
          retry={() => {
            void query.refetch();
          }}
        />
      ) : (
        <DataTable<RunListItem>
          columns={[
            {
              key: 'runId',
              header: '运行 ID',
              render: (run) => (
                <Link
                  to={runDetailPath(run)}
                  className="whitespace-nowrap font-mono text-[11.5px] font-medium text-[var(--accent)] hover:underline"
                >
                  {run.runId}
                </Link>
              ),
            },
            { key: 'projectId', header: '项目' },
            { key: 'dag', header: 'DAG' },
            {
              key: 'state',
              header: '状态',
              render: (run) => (
                <Badge tone={statusTone(run.state)}>
                  {statusLabel(run.state)}
                </Badge>
              ),
            },
            {
              key: 'currentPhase',
              header: '当前阶段',
              render: (run) => run.currentPhase ?? '—',
            },
            {
              key: 'updatedAt',
              header: '最近更新',
              render: (run) => formatTime(run.updatedAt),
            },
          ]}
          rows={query.data?.items ?? []}
          getKey={(run) => `${run.projectId}/${run.runId}`}
          empty={
            <EmptyState
              title="暂无运行"
              description="还没有运行记录。在对话中启动一次设计或变更运行后，这里会显示它。"
            />
          }
        />
      )}
    </div>
  );
}
