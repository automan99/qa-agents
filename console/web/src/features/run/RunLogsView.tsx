import { useQuery } from '@tanstack/react-query';
import { getLogs } from '../../api/endpoints';
import type { RunEvent } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { eventKey, useRunEvents } from './useRunEvents';
import { formatTime, statusLabel, statusTone } from './status';

const EVENT_LABELS: Record<string, string> = {
  phase_started: '阶段开始',
  phase_finished: '阶段完成',
  module_started: '模块开始',
  module_finished: '模块完成',
  gate_evaluated: '门禁评估',
  artifact_written: '产物写入',
  decision_required: '待决策',
  decision_resolved: '已决策',
};

function eventKindLabel(kind: string | undefined): string {
  if (!kind) {
    return '事件';
  }
  return EVENT_LABELS[kind] ?? kind;
}

function mergeEvents(live: RunEvent[], staticEvents: RunEvent[]): RunEvent[] {
  const seen = new Set<string>();
  const merged: RunEvent[] = [];
  for (const event of [...live, ...staticEvents]) {
    const key = eventKey(event);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(event);
  }
  return merged;
}

function EventFeed({ events }: { events: RunEvent[] }) {
  return (
    <ol role="list" aria-label="日志事件" className="space-y-1">
      {events.map((event, index) => (
        <li
          key={`${eventKey(event)}-${index}`}
          className="flex flex-wrap items-baseline gap-2 rounded-[var(--radius)] px-2 py-1 text-xs odd:bg-[var(--surface-muted)]"
        >
          <span className="font-mono text-[var(--text-muted)]">
            {formatTime(event.timestamp)}
          </span>
          {event.phase ? (
            <span className="font-medium">{event.phase}</span>
          ) : null}
          {event.agent ? <span>{event.agent}</span> : null}
          <Badge tone={event.status ? statusTone(event.status) : 'neutral'}>
            {eventKindLabel(event.event)}
          </Badge>
          {event.module ? (
            <span className="font-mono">[{event.module}]</span>
          ) : null}
          {event.status ? <span>{statusLabel(event.status)}</span> : null}
          {event.message ? (
            <span className="break-words">{event.message}</span>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return '加载运行日志失败';
}

export interface RunLogsViewProps {
  projectId: string;
  runId: string;
}

export function RunLogsView({ projectId, runId }: RunLogsViewProps) {
  const query = useQuery({
    queryKey: ['logs', projectId, runId],
    queryFn: () => getLogs(projectId, runId),
    enabled: Boolean(projectId && runId),
  });
  const liveEvents = useRunEvents(projectId, runId);

  if (query.isLoading) {
    return <Spinner label="加载运行日志" />;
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

  const events = mergeEvents(liveEvents, query.data?.events ?? []);

  return (
    <Card
      title="运行日志"
      actions={
        <Badge tone={liveEvents.length > 0 ? 'accent' : 'neutral'}>
          {liveEvents.length > 0
            ? `实时 ${liveEvents.length} 条`
            : '未收到实时事件'}
        </Badge>
      }
    >
      {events.length === 0 ? (
        <EmptyState
          title="暂无日志"
          description="本次运行还没有日志或进度事件。"
        />
      ) : (
        <Paginated
          items={events}
          resetKey={`${projectId}/${runId}`}
          renderItems={(pageEvents) => <EventFeed events={pageEvents} />}
        />
      )}
    </Card>
  );
}
