import type { RunStatus } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { formatTime, statusLabel, statusTone } from './status';

function phaseAgent(status: RunStatus, phase: string): string | null {
  const record = status.phases?.[phase] as
    | Record<string, unknown>
    | undefined;
  const value = record?.agent ?? record?.agent_name;
  return typeof value === 'string' && value ? value : null;
}

export function CurrentPhaseCard({ status }: { status: RunStatus }) {
  const phase = status.current_phase;
  const agent = phase ? phaseAgent(status, phase) : null;
  const progress = status.progress;
  const total = progress?.total_modules ?? 0;
  const finished = progress?.finished_modules ?? 0;
  const runningModules = progress?.running_modules ?? [];
  const phaseStatus = phase ? status.phases?.[phase]?.status : undefined;

  return (
    <Card title="当前阶段">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-[var(--text-muted)]">阶段</dt>
          <dd className="font-medium">{phase ?? '无活动阶段'}</dd>
        </div>
        {phaseStatus ? (
          <div>
            <dt className="text-xs text-[var(--text-muted)]">阶段状态</dt>
            <dd>
              <Badge tone={statusTone(phaseStatus)}>
                {statusLabel(phaseStatus)}
              </Badge>
            </dd>
          </div>
        ) : null}
        {agent ? (
          <div>
            <dt className="text-xs text-[var(--text-muted)]">代理</dt>
            <dd className="font-medium">{agent}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-xs text-[var(--text-muted)]">模块进度</dt>
          <dd className="font-medium">
            {total > 0 ? `${finished}/${total}` : '状态未知'}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--text-muted)]">最近事件</dt>
          <dd className="font-medium">
            {status.last_event_at
              ? formatTime(status.last_event_at)
              : '状态未知'}
          </dd>
        </div>
        {runningModules.length > 0 ? (
          <div className="sm:col-span-2">
            <dt className="text-xs text-[var(--text-muted)]">运行中模块</dt>
            <dd className="break-words font-medium">
              {runningModules.join('、')}
            </dd>
          </div>
        ) : null}
      </dl>
    </Card>
  );
}
