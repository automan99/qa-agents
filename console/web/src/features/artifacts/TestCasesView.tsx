import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { getTestCases } from '../../api/endpoints';
import type { TestCaseView } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import {
  apiErrorMessage,
  asStringArray,
  priorityTone,
  refText,
  riskText,
  riskTone,
  textOrDash,
} from './format';
import type { ArtifactViewProps } from './RequirementsView';

function TracePairs({ testCase }: { testCase: TestCaseView }) {
  const requirements = asStringArray(testCase.requirementIds);
  const testPoints = asStringArray(testCase.testPointIds);
  const pairs =
    requirements.length > 0 && testPoints.length > 0
      ? requirements.flatMap((requirement) =>
          testPoints.map((point) => `${requirement} → ${point}`),
        )
      : [...requirements, ...testPoints];

  if (pairs.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {pairs.map((pair) => (
        <Badge key={pair} tone="accent">
          {pair}
        </Badge>
      ))}
    </div>
  );
}

function caseList(values: string[], ordered = false): ReactNode {
  if (values.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  const content = values.map((value, index) => <li key={index}>{value}</li>);
  return ordered ? (
    <ol className="list-decimal space-y-1 pl-5">{content}</ol>
  ) : (
    <ul className="list-disc space-y-1 pl-5">{content}</ul>
  );
}

function SummaryBlock({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div>
      <p className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
        {label}
      </p>
      <div className="text-sm">{children}</div>
    </div>
  );
}

function TestCaseCard({ testCase }: { testCase: TestCaseView }) {
  const dimensions = asStringArray(testCase.coverageDimensions);
  const preconditions = asStringArray(testCase.preconditions);
  const steps = asStringArray(testCase.steps);
  const expectedResults = asStringArray(testCase.expectedResults);
  const testData = Array.isArray(testCase.testData) ? testCase.testData : [];

  return (
    <article className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-mono text-xs text-[var(--text-muted)]">
            {textOrDash(testCase.caseId)}
          </p>
          <h3 className="text-sm font-semibold">
            {textOrDash(testCase.title)}
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-[var(--text-muted)]">优先级</span>
          <Badge tone={priorityTone(testCase.priority)}>
            {textOrDash(testCase.priority)}
          </Badge>
          {testCase.riskLevel ? (
            <Badge tone={riskTone(testCase.riskLevel)}>
              {riskText(testCase.riskLevel)}
            </Badge>
          ) : null}
          <Badge tone="neutral">{textOrDash(testCase.status)}</Badge>
        </div>
      </header>

      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-[var(--text-muted)]">覆盖维度：</span>
        {dimensions.length > 0 ? (
          dimensions.map((dimension) => (
            <Badge key={dimension} tone="neutral">
              {dimension}
            </Badge>
          ))
        ) : (
          <span className="text-[var(--text-muted)]">—</span>
        )}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-[var(--text-muted)]">关联接口：</span>
        <span>{refText(testCase.interfaceRefs)}</span>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <SummaryBlock label="预期结果摘要">
          {caseList(expectedResults)}
        </SummaryBlock>
        <SummaryBlock label="前置条件">{caseList(preconditions)}</SummaryBlock>
        <SummaryBlock label="步骤">
          {caseList(steps, true)}
        </SummaryBlock>
        <SummaryBlock label="测试数据">
          {testData.length === 0 ? (
            <span className="text-[var(--text-muted)]">—</span>
          ) : (
            <ul className="space-y-1">
              {testData.map((data, index) => (
                <li key={index}>
                  <code className="break-all text-xs">
                    {JSON.stringify(data)}
                  </code>
                </li>
              ))}
            </ul>
          )}
        </SummaryBlock>
      </div>

      <div className="mt-3">
        <SummaryBlock label="追溯链">
          <TracePairs testCase={testCase} />
        </SummaryBlock>
      </div>
    </article>
  );
}

export function TestCasesView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['test-cases', projectId, runId],
    queryFn: () => getTestCases(projectId, runId),
  });

  if (query.isPending) {
    return <Spinner label="加载测试用例" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '测试用例加载失败')}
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
        title="暂无测试用例"
        description="该运行尚未产出测试用例，或用例清单为空。"
      />
    );
  }

  return (
    <div aria-label="测试用例列表" className="space-y-3">
      {items.map((testCase) => (
        <TestCaseCard key={testCase.caseId} testCase={testCase} />
      ))}
    </div>
  );
}
