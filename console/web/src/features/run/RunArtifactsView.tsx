import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getArtifacts } from '../../api/endpoints';
import type {
  ArtifactEntry,
  RunOverviewView as RunOverviewData,
} from '../../api/types';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { ArtifactPreviewDrawer } from '../artifacts/ArtifactPreviewDrawer';
import { TestCasesView } from '../artifacts/TestCasesView';
import { TestPointsView } from '../artifacts/TestPointsView';
import { apiErrorMessage } from '../artifacts/format';
import { formatTime } from './status';

export interface RunArtifactsViewProps {
  projectId: string;
  runId: string;
  overview?: RunOverviewData;
}

type BrowseKind = 'test_points' | 'test_cases';

function formatSize(size: number): string {
  if (size < 1024) {
    return `${size} B`;
  }
  return `${(size / 1024).toFixed(1)} KB`;
}

function CountCell({
  label,
  value,
}: {
  label: string;
  value: number | string;
}) {
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2">
      <p className="text-[11px] text-[var(--text-muted)]">{label}</p>
      <p className="mt-0.5 text-lg font-semibold">{value}</p>
    </div>
  );
}

function FileCard({
  entry,
  onOpen,
}: {
  entry: ArtifactEntry;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="min-w-0 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-muted)]"
    >
      <span className="block break-all font-mono text-xs">{entry.key}</span>
      <span className="mt-1 block text-[11px] text-[var(--text-muted)]">
        {formatSize(entry.size)} · {formatTime(entry.modifiedAt)}
      </span>
    </button>
  );
}

export function RunArtifactsView({
  projectId,
  runId,
  overview,
}: RunArtifactsViewProps) {
  const query = useQuery({
    queryKey: ['artifacts', projectId, runId],
    queryFn: () => getArtifacts(projectId, runId),
  });
  const [browse, setBrowse] = useState<BrowseKind>('test_points');
  const [selected, setSelected] = useState<ArtifactEntry | null>(null);

  if (query.isPending) {
    return <Spinner label="加载产物清单" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '产物清单加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const items = query.data?.items ?? [];
  if (items.length === 0) {
    return (
      <EmptyState
        title="暂无产物"
        description="该运行尚未产出可浏览的产物。"
      />
    );
  }

  const countType = (type: string) =>
    items.filter((item) => item.artifactType === type).length;
  const pointCount = overview?.testPoints?.total ?? '—';
  const caseCount = overview?.testCaseCount ?? '—';

  return (
    <div className="space-y-4">
      <Card title="运行产物">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          <CountCell label="需求" value={countType('requirement_ir')} />
          <CountCell label="策略" value={countType('strategy_ir')} />
          <CountCell label="测试点" value={pointCount} />
          <CountCell label="用例" value={caseCount} />
          <CountCell
            label="自动化"
            value={overview?.automationFileCount ?? '—'}
          />
          <CountCell
            label="执行报告"
            value={countType('execution_report_ir')}
          />
        </div>
      </Card>

      <Card
        title="产物浏览"
        actions={
          <div className="inline-flex gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-2)] p-0.5">
            <button
              type="button"
              aria-pressed={browse === 'test_points'}
              onClick={() => setBrowse('test_points')}
              className={[
                'rounded-full px-3 py-1 text-xs transition-colors',
                browse === 'test_points'
                  ? 'bg-[var(--surface)] font-medium text-[var(--text)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)]',
              ].join(' ')}
            >
              测试点 {pointCount}
            </button>
            <button
              type="button"
              aria-pressed={browse === 'test_cases'}
              onClick={() => setBrowse('test_cases')}
              className={[
                'rounded-full px-3 py-1 text-xs transition-colors',
                browse === 'test_cases'
                  ? 'bg-[var(--surface)] font-medium text-[var(--text)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)]',
              ].join(' ')}
            >
              用例 {caseCount}
            </button>
          </div>
        }
      >
        {browse === 'test_points' ? (
          <TestPointsView projectId={projectId} runId={runId} />
        ) : (
          <TestCasesView projectId={projectId} runId={runId} />
        )}
      </Card>

      <Card title="产物文件">
        <Paginated
          items={items}
          renderItems={(pageItems) => (
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {pageItems.map((entry) => (
                <FileCard
                  key={entry.key}
                  entry={entry}
                  onOpen={() => setSelected(entry)}
                />
              ))}
            </div>
          )}
        />
      </Card>

      <ArtifactPreviewDrawer
        open={selected !== null}
        onClose={() => setSelected(null)}
        projectId={projectId}
        runId={runId}
        entry={selected}
      />
    </div>
  );
}
