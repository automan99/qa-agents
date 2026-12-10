import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { getProductRequirement } from '../../api/endpoints';
import type {
  ProductCaseSummary,
  ProductFileEntry,
  ProductScriptSummary,
} from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { Tabs } from '../../ui/Tabs';
import { FilePreview } from './FilePreview';
import { formatTime } from './format';
import { ProductCaseDetail } from './ProductCaseDetail';
import { ProductCaseList } from './ProductCaseList';
import { ScriptPane } from './ScriptPane';

type RequirementTab =
  | 'design'
  | 'cases'
  | 'scripts'
  | 'assets'
  | 'commits'
  | 'runs';

const TABS = [
  { id: 'design', label: '设计' },
  { id: 'cases', label: '用例' },
  { id: 'scripts', label: '脚本' },
  { id: 'assets', label: '关键字与资源' },
  { id: 'commits', label: '提交历史' },
  { id: 'runs', label: '关联运行' },
];

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载需求失败';
}

function FileList({
  files,
  selected,
  onSelect,
}: {
  files: ProductFileEntry[];
  selected: string | null;
  onSelect: (path: string) => void;
}) {
  if (files.length === 0) {
    return <p className="text-[13px] text-[var(--text-muted)]">暂无文件</p>;
  }
  return (
    <Paginated
      items={files}
      renderItems={(pageItems) => (
        <ul className="flex flex-col gap-0.5">
          {pageItems.map((file) => {
            const active = file.path === selected;
            return (
              <li key={file.path}>
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelect(file.path)}
                  className={[
                    'flex w-full flex-col rounded-[8px] px-2 py-1.5 text-left text-[12px] transition-colors',
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]',
                  ].join(' ')}
                >
                  <span className="break-all font-mono">{file.path}</span>
                  <span className="text-[10.5px] text-[var(--text-faint)]">
                    {file.size} B · {formatTime(file.modifiedAt)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    />
  );
}

function ScriptGroup({
  title,
  items,
  selected,
  onSelect,
}: {
  title: string;
  items: ProductScriptSummary[];
  selected: string | null;
  onSelect: (path: string) => void;
}) {
  return (
    <section className="mb-3">
      <h4 className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.04em] text-[var(--text-faint)]">
        {title} · {items.length}
      </h4>
      {items.length === 0 ? (
        <p className="text-[12px] text-[var(--text-muted)]">无</p>
      ) : (
        <Paginated
          items={items}
          renderItems={(pageItems) => (
            <ul className="flex flex-col gap-0.5">
              {pageItems.map((item) => (
                <li key={item.path}>
                  <button
                    type="button"
                    aria-pressed={selected === item.path}
                    onClick={() => onSelect(item.path)}
                    className={[
                      'flex w-full flex-col rounded-[8px] px-2 py-1.5 text-left text-[12px] transition-colors',
                      selected === item.path
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                        : 'text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]',
                    ].join(' ')}
                  >
                    <span className="break-all font-mono">{item.path}</span>
                    <span className="flex flex-wrap items-center gap-1 text-[10.5px] text-[var(--text-faint)]">
                      {item.inferred ? (
                        <Badge tone="warning">按命名推断</Badge>
                      ) : null}
                      {item.linkedCaseIds.length > 0
                        ? item.linkedCaseIds.join('、')
                        : '未关联用例'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        />
      )}
    </section>
  );
}

export function RequirementPage() {
  const [params] = useSearchParams();
  const path = params.get('path');
  const [tab, setTab] = useState<RequirementTab>('design');
  const [selectedDesign, setSelectedDesign] = useState<string | null>(null);
  const [selectedCase, setSelectedCase] = useState<ProductCaseSummary | null>(
    null,
  );
  const [selectedScript, setSelectedScript] = useState<string | null>(null);
  const [selectedAsset, setSelectedAsset] = useState<{
    kind: 'keyword' | 'resource';
    path: string;
  } | null>(null);

  const query = useQuery({
    queryKey: ['product-requirement', path ?? 'none'],
    queryFn: () => getProductRequirement(path ?? ''),
    enabled: Boolean(path),
  });

  if (!path) {
    return (
      <EmptyState
        title="缺少需求路径"
        description="请从产品页的「需求健康」进入。"
      />
    );
  }
  if (query.isPending) {
    return <Spinner label="加载需求" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={errorMessage(query.error)}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }
  const detail = query.data;
  if (!detail) {
    return <EmptyState title="需求不存在" />;
  }

  const linkedScripts = detail.scripts.filter(
    (item) => item.linkedCaseIds.length > 0,
  );
  const unlinkedScripts = detail.scripts.filter(
    (item) => item.linkedCaseIds.length === 0,
  );
  const lastCommit = detail.lastCommit
    ? `${detail.lastCommit.shortSha} · ${formatTime(detail.lastCommit.at)}`
    : '无提交记录';
  const linkedRun = detail.linkedRun
    ? `${detail.linkedRun.projectId}/${detail.linkedRun.runId}`
    : '未关联';

  return (
    <div className="min-w-0">
      <PageHeader
        title={detail.id}
        description={
          <span>
            正式产物 / {detail.id} · {detail.caseCount} 用例 ·{' '}
            {detail.scriptCount} 脚本 · {detail.designFileCount} 设计文件 · 最近提交{' '}
            {lastCommit} · 关联运行 {linkedRun}
          </span>
        }
        actions={
          <Link
            to="/product?tab=health"
            className="inline-flex h-8 items-center rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[12px] font-medium text-[var(--text)] hover:bg-[var(--surface-muted)]"
          >
            返回产品
          </Link>
        }
      />

      <Tabs
        tabs={TABS}
        value={tab}
        onChange={(id) => setTab(id as RequirementTab)}
      />

      <div className="mt-4 min-w-0">
        {tab === 'design' ? (
          <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
            <Card title="设计文件">
              <FileList
                files={detail.designFiles}
                selected={selectedDesign}
                onSelect={setSelectedDesign}
              />
            </Card>
            <Card title="原文预览">
              {selectedDesign === null ? (
                <EmptyState title="选择文件预览" />
              ) : (
                <FilePreview kind="design" path={selectedDesign} />
              )}
            </Card>
          </div>
        ) : tab === 'cases' ? (
          selectedCase !== null ? (
            <ProductCaseDetail
              requirement={detail.id}
              summary={selectedCase}
              onBack={() => setSelectedCase(null)}
            />
          ) : (
            <ProductCaseList cases={detail.cases} onOpen={setSelectedCase} />
          )
        ) : tab === 'scripts' ? (
          <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
            <Card title="脚本">
              <ScriptGroup
                title="已关联"
                items={linkedScripts}
                selected={selectedScript}
                onSelect={setSelectedScript}
              />
              <ScriptGroup
                title="未关联"
                items={unlinkedScripts}
                selected={selectedScript}
                onSelect={setSelectedScript}
              />
            </Card>
            <Card title="代码">
              {selectedScript === null ? (
                <EmptyState title="选择脚本查看代码" />
              ) : (
                <ScriptPane
                  requirement={detail.id}
                  script={{ path: selectedScript, inferred: true }}
                />
              )}
            </Card>
          </div>
        ) : tab === 'assets' ? (
          <div className="flex flex-col gap-4">
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="关键字">
                <FileList
                  files={detail.keywordFiles}
                  selected={
                    selectedAsset?.kind === 'keyword'
                      ? selectedAsset.path
                      : null
                  }
                  onSelect={(item) =>
                    setSelectedAsset({ kind: 'keyword', path: item })
                  }
                />
              </Card>
              <Card title="资源">
                <FileList
                  files={detail.resourceFiles}
                  selected={
                    selectedAsset?.kind === 'resource'
                      ? selectedAsset.path
                      : null
                  }
                  onSelect={(item) =>
                    setSelectedAsset({ kind: 'resource', path: item })
                  }
                />
              </Card>
            </div>
            {selectedAsset !== null ? (
              <Card title="预览">
                <FilePreview
                  kind={selectedAsset.kind}
                  path={selectedAsset.path}
                />
              </Card>
            ) : null}
          </div>
        ) : tab === 'commits' ? (
          detail.commits.length === 0 ? (
            <EmptyState title="暂无提交记录" />
          ) : (
            <Paginated
              items={detail.commits}
              renderItems={(pageItems) => (
                <div className="overflow-x-auto rounded-[18px] border border-[var(--border)] bg-[var(--surface)]">
                  <table className="w-full text-[13px]">
                    <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
                      <tr>
                        <th className="px-4 py-3 font-medium">Commit</th>
                        <th className="px-4 py-3 font-medium">时间</th>
                        <th className="px-4 py-3 font-medium">说明</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageItems.map((commit) => (
                        <tr
                          key={commit.sha}
                          className="border-t border-[var(--border)]"
                        >
                          <td className="px-4 py-3 font-mono text-[11.5px]">
                            {commit.shortSha}
                          </td>
                          <td className="px-4 py-3">{formatTime(commit.at)}</td>
                          <td className="px-4 py-3">{commit.subject}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            />
          )
        ) : detail.linkedRuns.length === 0 ? (
          <EmptyState
            title="暂无关联运行"
            description="入库功能暂缓；当前只从入库记录建立运行与需求的关联。"
          />
        ) : (
          <Paginated
            items={detail.linkedRuns}
            renderItems={(pageItems) => (
              <ul className="flex flex-col gap-1.5">
                {pageItems.map((run) => (
                  <li
                    key={`${run.projectId}/${run.runId}`}
                    className="font-mono text-[12px]"
                  >
                    {run.projectId}/{run.runId}
                  </li>
                ))}
              </ul>
            )}
          />
        )}
      </div>
    </div>
  );
}
