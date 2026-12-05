import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getProductCase } from '../../api/endpoints';
import type {
  ProductCaseDetail as ProductCaseDetailData,
  ProductCaseSummary,
} from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { Tabs } from '../../ui/Tabs';
import { copyText } from './copy';
import { ScriptPane } from './ScriptPane';
import { YamlView } from './YamlView';

export interface ProductCaseDetailProps {
  requirement: string;
  summary: ProductCaseSummary;
  onBack: () => void;
}

type DetailTab = 'document' | 'yaml' | 'script';

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载用例详情失败';
}

function DocumentView({ detail }: { detail: ProductCaseDetailData }) {
  return (
    <div className="flex min-w-0 flex-col gap-5 text-[13px]">
      <section>
        <h4 className="mb-1.5 text-[12px] font-medium text-[var(--text-muted)]">
          前置条件
        </h4>
        {detail.preconditions.length === 0 ? (
          <p className="text-[var(--text-muted)]">无前置条件</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5">
            {detail.preconditions.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h4 className="mb-1.5 text-[12px] font-medium text-[var(--text-muted)]">
          测试数据
        </h4>
        <pre className="overflow-x-auto rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)] p-3 font-mono text-[11.5px]">
          {JSON.stringify(detail.testData, null, 2)}
        </pre>
      </section>

      <section>
        <h4 className="mb-1.5 text-[12px] font-medium text-[var(--text-muted)]">
          测试步骤
        </h4>
        {detail.steps.length === 0 ? (
          <p className="text-[var(--text-muted)]">无测试步骤</p>
        ) : (
          <div className="overflow-x-auto rounded-[10px] border border-[var(--border)]">
            <table className="w-full text-[12.5px]">
              <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="w-10 px-3 py-2 font-medium">#</th>
                  <th className="px-3 py-2 font-medium">操作</th>
                  <th className="px-3 py-2 font-medium">预期</th>
                </tr>
              </thead>
              <tbody>
                {detail.steps.map((step, index) => (
                  <tr key={`${index}-${step.action}`} className="border-t border-[var(--border)]">
                    <td className="px-3 py-2 text-[var(--text-faint)]">
                      {index + 1}
                    </td>
                    <td className="px-3 py-2">{step.action}</td>
                    <td className="px-3 py-2">{step.expected}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h4 className="mb-1.5 text-[12px] font-medium text-[var(--text-muted)]">
          追溯
        </h4>
        <dl className="grid gap-2 sm:grid-cols-3">
          <div>
            <dt className="text-[11px] text-[var(--text-faint)]">需求</dt>
            <dd className="break-words font-mono text-[11.5px]">
              {detail.requirementIds.length === 0
                ? '未关联'
                : detail.requirementIds.join('、')}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-[var(--text-faint)]">测试点</dt>
            <dd className="break-words font-mono text-[11.5px]">
              {detail.testPointIds.length === 0
                ? '未关联'
                : detail.testPointIds.join('、')}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-[var(--text-faint)]">设计方法</dt>
            <dd className="text-[11.5px]">{detail.designMethod ?? '未标注'}</dd>
          </div>
        </dl>
      </section>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
        <span className="break-all font-mono text-[11px] text-[var(--text-muted)]">
          来源：{detail.file}
        </span>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            void copyText(detail.file);
          }}
        >
          复制 YAML 路径
        </Button>
      </footer>
    </div>
  );
}

export function ProductCaseDetail({
  requirement,
  summary,
  onBack,
}: ProductCaseDetailProps) {
  const [tab, setTab] = useState<DetailTab>('document');
  const query = useQuery({
    queryKey: ['product-case', requirement, summary.file, summary.id],
    queryFn: () => getProductCase(requirement, summary.file, summary.id),
  });

  if (query.isPending) {
    return <Spinner label="加载用例详情" />;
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
    return <EmptyState title="用例不存在" />;
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div>
          <Button variant="ghost" size="sm" onClick={onBack}>
            返回列表
          </Button>
        </div>
        <h3 className="text-[19px] font-semibold tracking-[-0.01em]">
          {detail.title}
        </h3>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-[var(--text-muted)]">
          <span className="font-mono">{detail.caseCode ?? detail.id}</span>
          <Badge tone="accent">{detail.priority}</Badge>
          <span>{detail.modulePath}</span>
          <Badge tone="neutral">
            <span title="未关联运行，生命周期未知">未知</span>
          </Badge>
          {detail.legacy ? <Badge tone="warning">legacy</Badge> : null}
          {detail.tags.map((tag) => (
            <span key={tag} className="text-[var(--text-faint)]">
              #{tag}
            </span>
          ))}
        </div>
      </div>

      {detail.legacy ? (
        <p
          role="note"
          className="rounded-[10px] border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-3 py-2 text-[12px] text-[var(--warning)]"
        >
          legacy Case YAML，需导入 / 需迁移；结构化字段可能不完整。
        </p>
      ) : null}

      <Tabs
        tabs={[
          { id: 'document', label: '文本用例' },
          { id: 'yaml', label: 'YAML' },
          { id: 'script', label: '脚本' },
        ]}
        value={tab}
        onChange={(id) => setTab(id as DetailTab)}
      />

      <div className="min-w-0">
        {tab === 'yaml' ? (
          <YamlView source={detail.raw} />
        ) : tab === 'script' ? (
          <ScriptPane requirement={requirement} script={detail.script} />
        ) : (
          <DocumentView detail={detail} />
        )}
      </div>
    </div>
  );
}
