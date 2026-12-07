import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';

import {
  approveWaiverLink,
  getWaiverLink,
} from '../../api/endpoints';
import type { ApproveLinkResult } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage } from '../artifacts/format';

function ResultView({ result }: { result: ApproveLinkResult }) {
  switch (result.status) {
    case 'signed':
      return <p className="text-sm font-medium">豁免已签署</p>;
    case 'pending_approval': {
      const remaining =
        result.required_approvers - result.approvals.length;
      return (
        <p className="text-sm">
          已记录审批，还需 {Math.max(0, remaining)} 位审批人。
        </p>
      );
    }
    case 'signed_gate_failed':
      return (
        <div className="space-y-2 text-sm">
          <p className="font-medium">豁免已签署，但 G4 未通过</p>
          <ul className="list-disc space-y-1 pl-5 text-[var(--danger)]">
            {(result.gate.blockers ?? []).map((blocker) => (
              <li key={blocker} className="break-words">
                {blocker}
              </li>
            ))}
          </ul>
        </div>
      );
    case 'signed_coverage_failed':
      return (
        <p className="text-sm text-[var(--danger)]">
          豁免已签署，但 check-coverage 失败：{result.coverage_error}
        </p>
      );
    case 'sign_failed':
      return (
        <div className="space-y-2 text-sm">
          <p className="text-[var(--danger)]">签署失败：{result.error}</p>
          <p className="text-[var(--text-muted)]">
            请联系发起人重新生成审批链接。
          </p>
        </div>
      );
  }
}

export function WaiverApprovalPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<ApproveLinkResult | null>(null);

  const query = useQuery({
    queryKey: ['waiver-link', token],
    queryFn: () => getWaiverLink(token),
    enabled: token !== '',
    refetchOnWindowFocus: false,
  });
  const approve = useMutation({
    mutationFn: () => approveWaiverLink(token),
    onSuccess: (value) => {
      setResult(value);
      setConfirming(false);
    },
  });

  if (result !== null) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] px-4 py-10 text-[var(--text)]">
        <div className="w-full max-w-md">
          <Card title="审批结果">
            <ResultView result={result} />
          </Card>
        </div>
      </div>
    );
  }
  if (query.isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)]">
        <Spinner label="加载豁免链接" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] px-4">
        <div className="w-full max-w-md">
          <ErrorState
            message={apiErrorMessage(query.error, '链接加载失败')}
            retry={() => {
              void query.refetch();
            }}
          />
        </div>
      </div>
    );
  }
  const data = query.data;
  if (!data) {
    return null;
  }
  const waiver = data.waiver;
  const verifications = waiver.compensating_verification ?? [];
  const remaining = Math.max(
    0,
    data.requiredApprovers - data.approvals.length,
  );

  return (
    <div className="flex min-h-screen justify-center bg-[var(--bg)] px-4 py-10 text-[var(--text)]">
      <div className="w-full max-w-2xl space-y-4">
        <div>
          <p className="text-xs font-medium tracking-[0.08em] text-[var(--text-muted)]">
            ATD · 豁免审批
          </p>
          <h1 className="mt-1 text-xl font-semibold">确认覆盖豁免</h1>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            链接持有者即可审批；本次审批会记录你的 TP 身份。
          </p>
        </div>

        <Card
          title={`${waiver.waiver_id ?? '豁免'} · ${
            waiver.obligation_id ?? '—'
          }`}
        >
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="text-xs text-[var(--text-muted)]">风险等级</dt>
              <dd className="mt-0.5">
                <Badge>{waiver.risk_level ?? '—'}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">理由</dt>
              <dd className="mt-0.5 break-words">
                {waiver.rationale || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">残余风险</dt>
              <dd className="mt-0.5 break-words">
                {waiver.residual_risk || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">
                残余风险负责人
              </dt>
              <dd className="mt-0.5 break-words">
                {waiver.residual_risk_owner || '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">
                补偿性验证
              </dt>
              <dd className="mt-0.5">
                {verifications.length > 0 ? (
                  <ul className="space-y-1">
                    {verifications.map((entry, index) => (
                      <li
                        key={`${entry.type ?? 'verification'}-${index}`}
                        className="break-words"
                      >
                        <span className="font-mono text-xs">
                          {entry.type || '—'}
                        </span>
                        ：{entry.description || '—'}
                        {entry.evidence_ref
                          ? `（证据：${entry.evidence_ref}）`
                          : ''}
                        {entry.schedule
                          ? `（计划：${entry.schedule}）`
                          : ''}
                      </li>
                    ))}
                  </ul>
                ) : (
                  '—'
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">整改计划</dt>
              <dd className="mt-0.5 break-words">
                {waiver.remediation_plan
                  ? `${waiver.remediation_plan.description || '—'}（目标：${
                      waiver.remediation_plan.target_date || '—'
                    }）`
                  : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">有效期</dt>
              <dd className="mt-0.5">{waiver.expires_at || '—'}</dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">已审批人</dt>
              <dd className="mt-0.5 break-words">
                {data.approvals.length > 0
                  ? data.approvals.map((item) => item.name).join('、')
                  : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--text-muted)]">
                还需审批人数
              </dt>
              <dd className="mt-0.5">{remaining}</dd>
            </div>
          </dl>
        </Card>

        {result ? (
          <Card title="审批结果">
            <ResultView result={result} />
          </Card>
        ) : null}

        {!result && data.canApprove ? (
          <Card title="审批">
            {!confirming ? (
              <button
                type="button"
                onClick={() => setConfirming(true)}
                className="inline-flex h-9 items-center rounded-[9px] bg-[var(--accent)] px-4 text-sm font-medium text-white"
              >
                确认豁免
              </button>
            ) : (
              <div className="space-y-3">
                <p className="text-sm">
                  确认提交后，将以你的 TP
                  身份完成签名并执行 G4；该链接只能使用一次。
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => approve.mutate()}
                    disabled={approve.isPending}
                    className="inline-flex h-9 items-center rounded-[9px] bg-[var(--accent)] px-4 text-sm font-medium text-white disabled:opacity-60"
                  >
                    {approve.isPending ? '提交中…' : '确认提交'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirming(false)}
                    className="inline-flex h-9 items-center rounded-[9px] border border-[var(--border)] px-4 text-sm"
                  >
                    取消
                  </button>
                </div>
                {approve.isError ? (
                  <div
                    role="alert"
                    className="space-y-1 text-sm text-[var(--danger)]"
                  >
                    <p>
                      {apiErrorMessage(approve.error, '审批提交失败')}
                    </p>
                    <p className="text-[var(--text-muted)]">
                      请联系发起人重新生成审批链接。
                    </p>
                  </div>
                ) : null}
              </div>
            )}
          </Card>
        ) : null}

        {!result && !data.canApprove ? (
          <Card title="状态">
            <p className="text-sm">
              该链接当前不可审批（{data.link.status}）。
            </p>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
