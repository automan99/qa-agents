import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { markReviewItem, unmarkReviewItem } from '../../api/endpoints';
import type { ReviewMark, TestCaseView, TestPointView } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Drawer } from '../../ui/Drawer';
import { Toggle } from '../../ui/Toggle';
import {
  asStringArray,
  priorityTone,
  riskText,
  riskTone,
  textOrDash,
} from '../artifacts/format';
import type { ReviewItemRow } from './ReviewItems';

function DetailBlock({
  label,
  values,
  ordered = false,
}: {
  label: string;
  values: string[];
  ordered?: boolean;
}) {
  return (
    <div>
      <p className="mb-1 text-xs font-semibold text-[var(--text-muted)]">
        {label}
      </p>
      {values.length === 0 ? (
        <p className="text-sm text-[var(--text-muted)]">—</p>
      ) : ordered ? (
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          {values.map((value, index) => (
            <li key={index}>{value}</li>
          ))}
        </ol>
      ) : (
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {values.map((value, index) => (
            <li key={index}>{value}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ItemDetails({ item }: { item: ReviewItemRow }) {
  if (item.kind === 'artifact') {
    return (
      <div className="space-y-3 text-sm">
        <div>
          <h3 className="break-all font-mono text-base font-semibold">
            {item.id}
          </h3>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            整份产物评审
          </p>
        </div>
        <p className="text-[var(--text-muted)]">
          在下方填写问题说明；提交后代理会按整份产物返工。
        </p>
      </div>
    );
  }

  const raw = item.raw ?? {};
  const priority = (raw as { priority?: string }).priority;
  const riskLevel = (raw as { riskLevel?: string }).riskLevel;
  const status = (raw as { status?: string }).status;
  const title = (raw as { title?: unknown }).title;
  const moduleName = (raw as { module?: unknown }).module;

  return (
    <div className="space-y-4 text-sm">
      <div>
        <h3 className="text-base font-semibold">{textOrDash(title)}</h3>
        <p className="mt-1 font-mono text-xs text-[var(--text-muted)]">
          {textOrDash(item.id)}
        </p>
        <p className="text-xs text-[var(--text-muted)]">
          模块：{textOrDash(moduleName)}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={priorityTone(priority)}>{textOrDash(priority)}</Badge>
        <Badge tone={riskTone(riskLevel)}>{riskText(riskLevel)}</Badge>
        <Badge tone="neutral">{textOrDash(status)}</Badge>
      </div>

      {item.kind === 'test_case' ? (
        <>
          <DetailBlock
            label="前置条件"
            values={asStringArray((raw as TestCaseView).preconditions)}
          />
          <DetailBlock
            label="步骤"
            values={asStringArray((raw as TestCaseView).steps)}
            ordered
          />
          <DetailBlock
            label="预期结果"
            values={asStringArray((raw as TestCaseView).expectedResults)}
          />
          <DetailBlock
            label="覆盖维度"
            values={asStringArray((raw as TestCaseView).coverageDimensions)}
          />
        </>
      ) : (
        <>
          <DetailBlock
            label="预期结果摘要"
            values={
              (raw as TestPointView).expectedSummary
                ? [String((raw as TestPointView).expectedSummary)]
                : []
            }
          />
          <DetailBlock
            label="覆盖维度"
            values={asStringArray((raw as TestPointView).coverageDimensions)}
          />
          <DetailBlock
            label="关联需求"
            values={asStringArray((raw as TestPointView).requirementIds)}
          />
          <DetailBlock
            label="设计方法"
            values={asStringArray((raw as TestPointView).designMethods)}
          />
        </>
      )}
    </div>
  );
}

export interface ReviewMarkDrawerProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  runId: string;
  reviewId: string;
  item: ReviewItemRow | null;
  mark: ReviewMark | null;
  /** Explicit desired state from a row toggle; absent derives from the mark. */
  initialProblem?: boolean;
  disabled?: boolean;
}

export function ReviewMarkDrawer({
  open,
  onClose,
  projectId,
  runId,
  reviewId,
  item,
  mark,
  initialProblem,
  disabled = false,
}: ReviewMarkDrawerProps) {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState(false);
  const [note, setNote] = useState('');
  const [suggestion, setSuggestion] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !item) {
      return;
    }
    setProblem(initialProblem ?? Boolean(mark));
    setNote(mark?.note ?? '');
    setSuggestion(mark?.suggestion ?? '');
    setError(null);
    // Reset only when the drawer opens or switches to another item.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id]);

  async function save(): Promise<void> {
    if (!item) {
      return;
    }
    if (problem && !note.trim()) {
      setError('请填写说明');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (problem) {
        await markReviewItem(projectId, runId, reviewId, {
          item_id: item.id,
          note: note.trim(),
          suggestion: suggestion.trim() || undefined,
        });
      } else if (mark) {
        await unmarkReviewItem(projectId, runId, reviewId, item.id);
      }
      await queryClient.invalidateQueries({
        queryKey: ['reviews', projectId, runId],
      });
      onClose();
    } catch (caught) {
      setError(
        caught instanceof ApiError || caught instanceof Error
          ? caught.message
          : '保存失败',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Drawer
      open={open && item !== null}
      onClose={onClose}
      title={item ? `评审 ${item.id}` : '评审条目'}
    >
      {item ? (
        <div className="space-y-4">
          <ItemDetails item={item} />

          <div className="space-y-3 border-t border-[var(--border)] pt-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">有问题</span>
              <Toggle
                checked={problem}
                onChange={setProblem}
                disabled={disabled || saving}
                label="有问题"
              />
            </div>
            <label className="block text-sm">
              <span className="text-[var(--text-muted)]">说明（必填）</span>
              <textarea
                aria-label="说明"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                disabled={!problem || disabled || saving}
                rows={4}
                className="mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-2 text-sm disabled:opacity-50"
              />
            </label>
            <label className="block text-sm">
              <span className="text-[var(--text-muted)]">建议（可选）</span>
              <textarea
                aria-label="建议"
                value={suggestion}
                onChange={(event) => setSuggestion(event.target.value)}
                disabled={!problem || disabled || saving}
                rows={2}
                className="mt-1 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-2 text-sm disabled:opacity-50"
              />
            </label>
            {error ? (
              <p role="alert" className="text-sm text-[var(--danger)]">
                {error}
              </p>
            ) : null}
            <div className="flex items-center gap-2">
              <Button
                onClick={() => {
                  void save();
                }}
                disabled={disabled || saving}
              >
                {saving ? '保存中' : '保存'}
              </Button>
              <Button variant="secondary" onClick={onClose} disabled={saving}>
                取消
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </Drawer>
  );
}
