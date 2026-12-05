import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { answerDecision } from '../../api/endpoints';
import type { DecisionRecord, RunStatus } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { formatTime } from './status';

const KIND_LABEL: Record<DecisionRecord['kind'], string> = {
  clarify: '澄清',
  choose: '选择',
  confirm: '确认',
};

function OpenDecisionCard({
  decision,
  projectId,
  runId,
}: {
  decision: DecisionRecord;
  projectId: string;
  runId: string;
}) {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState('');
  const [custom, setCustom] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(): Promise<void> {
    const body = selected
      ? { option_id: selected }
      : custom.trim()
        ? { custom: custom.trim() }
        : null;
    if (!body) {
      setError('请选择一个选项或填写回答');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await answerDecision(projectId, runId, decision.decision_id, body);
      setSubmitted(true);
      await queryClient.invalidateQueries({
        queryKey: ['run', projectId, runId],
      });
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setError('已在另一处回答，已刷新');
        await queryClient.invalidateQueries({
          queryKey: ['run', projectId, runId],
        });
      } else if (caught instanceof ApiError && caught.status === 410) {
        setError('决策已过期');
      } else {
        setError(caught instanceof Error ? caught.message : '回答失败');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="accent">{KIND_LABEL[decision.kind]}</Badge>
        <Badge>{decision.phase}</Badge>
      </div>
      <p className="mt-2 text-sm font-medium">{decision.question}</p>
      {decision.context ? (
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          {decision.context}
        </p>
      ) : null}
      {decision.options.length > 0 ? (
        <div
          role="radiogroup"
          aria-label={`${decision.decision_id} 选项`}
          className="mt-3 space-y-2"
        >
          {decision.options.map((option) => (
            <label key={option.id} className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name={`decision-${decision.decision_id}`}
                value={option.id}
                checked={selected === option.id}
                onChange={() => {
                  setSelected(option.id);
                  setCustom('');
                }}
                aria-label={option.label}
                className="mt-1"
              />
              <span>
                <span className="font-medium">{option.label}</span>
                {option.description ? (
                  <span className="block text-xs text-[var(--text-muted)]">
                    {option.description}
                  </span>
                ) : null}
              </span>
            </label>
          ))}
        </div>
      ) : null}
      {decision.allow_custom ? (
        <label className="mt-3 block text-sm">
          <span className="text-[var(--text-muted)]">自定义回答</span>
          <textarea
            aria-label="自定义回答"
            value={custom}
            onChange={(event) => {
              setCustom(event.target.value);
              setSelected('');
            }}
            className="mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-2 text-sm"
            rows={2}
          />
        </label>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          onClick={() => {
            void submit();
          }}
          disabled={submitting || submitted}
        >
          {submitted ? '已提交' : submitting ? '提交中' : '提交回答'}
        </Button>
        <span className="text-xs text-[var(--text-muted)]">
          也可以在会话中回答；两边先答先赢。
        </span>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function DecisionsPanel({ status }: { status: RunStatus }) {
  const decisions = status.decisions ?? [];
  const open = decisions.filter((decision) => decision.status === 'open');
  const answered = decisions.filter((decision) => decision.status === 'answered');
  const legacy = status.pending_decisions ?? [];

  return (
    <Card
      title="待决策事项"
      actions={
        <Badge tone={open.length > 0 ? 'warning' : 'neutral'}>
          {open.length} 项待回答
        </Badge>
      }
    >
      {open.length === 0 && answered.length === 0 && legacy.length === 0 ? (
        <p className="text-sm text-[var(--text-muted)]">暂无待决策事项</p>
      ) : (
        <div className="space-y-4">
          {open.length > 0 ? (
            <div className="space-y-3">
              {open.map((decision) => (
                <OpenDecisionCard
                  key={decision.decision_id}
                  decision={decision}
                  projectId={status.project_id}
                  runId={status.run_id}
                />
              ))}
            </div>
          ) : null}
          {answered.length > 0 ? (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                已决策
              </h3>
              <div className="mt-2 space-y-2">
                {answered.map((decision) => (
                  <details
                    key={decision.decision_id}
                    className="rounded-[var(--radius)] border border-[var(--border)] px-3 py-2"
                  >
                    <summary className="cursor-pointer text-sm">
                      <span>{decision.question}</span>
                      {decision.answer?.text ? (
                        <span className="ml-2 font-medium">
                          {decision.answer.text}
                        </span>
                      ) : null}
                    </summary>
                    <p className="mt-2 text-xs text-[var(--text-muted)]">
                      <span>
                        {decision.answered_via === 'cli'
                          ? '已在会话回答'
                          : '已在控制台回答'}
                      </span>
                      {decision.answered_at ? (
                        <span> · {formatTime(decision.answered_at)}</span>
                      ) : null}
                    </p>
                  </details>
                ))}
              </div>
            </div>
          ) : null}
          {legacy.length > 0 ? (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                其他阻塞项
              </h3>
              <ul
                role="list"
                aria-label="其他阻塞项"
                className="mt-2 space-y-2"
              >
                {legacy.map((item, index) => (
                  <li
                    key={item.id ?? `${item.source}-${index}`}
                    className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-sm"
                  >
                    <Badge tone="warning">{item.source}</Badge>
                    <p className="mt-1 break-words">{item.message}</p>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}
    </Card>
  );
}
