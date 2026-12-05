import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ApiError } from '../../api/client';
import { getArtifact } from '../../api/endpoints';
import type { WorkflowPlanIr, WorkflowPlanStep } from '../../api/types';
import { Badge } from '../../ui/Badge';
import type { BadgeTone } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { DataTable } from '../../ui/DataTable';
import type { DataTableColumn } from '../../ui/DataTable';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage, asStringArray, textOrDash } from './format';
import type { ArtifactViewProps } from './RequirementsView';

const FILE = 'workflow-plan-ir.json';

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

function statusTone(status: string | undefined): BadgeTone {
  switch (status) {
    case 'completed':
      return 'success';
    case 'running':
      return 'accent';
    case 'failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

function Fact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div>
      <dt className="text-xs font-semibold text-[var(--text-muted)]">
        {label}
      </dt>
      <dd className="mt-1 text-sm">{children}</dd>
    </div>
  );
}

const STEP_COLUMNS: DataTableColumn<WorkflowPlanStep>[] = [
  {
    key: 'step_id',
    header: '步骤',
    render: (step) => (
      <span className="font-mono text-xs">{textOrDash(step.step_id)}</span>
    ),
  },
  { key: 'kind', header: '类型' },
  {
    key: 'enabled',
    header: '启用',
    render: (step) => (
      <Badge tone={step.enabled ? 'success' : 'neutral'}>
        {step.enabled ? '启用' : '停用'}
      </Badge>
    ),
  },
  {
    key: 'status',
    header: '状态',
    render: (step) =>
      step.status ? (
        <Badge tone={statusTone(step.status)}>{step.status}</Badge>
      ) : (
        '—'
      ),
  },
  {
    key: 'reason',
    header: '说明',
    render: (step) => textOrDash(step.reason),
  },
];

export function WorkflowPlanView({ projectId, runId }: ArtifactViewProps) {
  const query = useQuery({
    queryKey: ['workflow-plan', projectId, runId],
    queryFn: () => getArtifact<WorkflowPlanIr>(projectId, runId, FILE),
    retry: false,
  });

  if (query.isPending) {
    return <Spinner label="加载运行计划" />;
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return (
        <EmptyState
          title="该运行还没有 workflow-plan-ir"
          description="运行计划产物尚未生成。"
        />
      );
    }
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '运行计划加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const plan = query.data?.data;
  if (!plan) {
    return (
      <EmptyState
        title="该运行还没有 workflow-plan-ir"
        description="运行计划产物尚未生成。"
      />
    );
  }

  const detected = plan.detected;
  const baseline = detected?.baseline ?? null;
  const docChanges = asStringArray(detected?.doc_changes);
  const steps = Array.isArray(plan.steps) ? plan.steps : [];
  const needsConfirmation = Boolean(plan.confirmation?.required);

  return (
    <div className="space-y-4">
      <Card
        title="运行计划"
        actions={
          <Badge tone={needsConfirmation ? 'warning' : 'success'}>
            {needsConfirmation ? '需要确认' : '无需确认'}
          </Badge>
        }
      >
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="font-mono text-xs text-[var(--text-muted)]">
            {textOrDash(plan.plan_id)}
          </span>
          <span className="text-sm font-semibold">
            {textOrDash(plan.intent)}
          </span>
        </div>
      </Card>

      <Card title="检测结果">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Fact label="基线">
            {baseline ? (
              <>
                <span className="font-mono text-xs">
                  {textOrDash(baseline.id)}
                </span>
                <span className="mt-0.5 block break-all text-xs text-[var(--text-muted)]">
                  {textOrDash(baseline.path)}
                </span>
              </>
            ) : (
              <span className="text-[var(--text-muted)]">—</span>
            )}
          </Fact>
          <Fact label={`文档变更（${docChanges.length}）`}>
            {docChanges.length > 0 ? (
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {docChanges.map((change) => (
                  <li key={change} className="break-all">
                    {change}
                  </li>
                ))}
              </ul>
            ) : (
              <span className="text-[var(--text-muted)]">—</span>
            )}
          </Fact>
          <Fact label="自动化画像">
            {textOrDash(detected?.automation_profile)}
          </Fact>
          <Fact label="已有运行">
            {detected?.existing_run ? (
              <span className="font-mono text-xs">
                {detected.existing_run}
              </span>
            ) : (
              <span className="text-[var(--text-muted)]">—</span>
            )}
          </Fact>
        </dl>
      </Card>

      <Card title="执行步骤">
        <DataTable
          columns={STEP_COLUMNS}
          rows={steps}
          getKey={(step) => step.step_id}
          empty={
            <p className="text-sm text-[var(--text-muted)]">未规划任何步骤。</p>
          }
        />
      </Card>

      {plan.current_step || plan.reason ? (
        <Card title="当前进度">
          {plan.current_step ? (
            <p className="text-sm">
              当前步骤：
              <span className="font-mono text-xs">{plan.current_step}</span>
            </p>
          ) : null}
          {plan.reason ? (
            <p className="mt-1 text-sm text-[var(--text-muted)]">
              {plan.reason}
            </p>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
