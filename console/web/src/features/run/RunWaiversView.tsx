import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  approveWaiverSelfDeclared,
  getRunWaivers,
  getWaiverLinks,
  rerunGate,
  resetWaiverApprovals,
} from '../../api/endpoints';
import type {
  ApproveSelfDeclaredView,
  GateCheckView,
  WaiverApprovalView,
  WaiverCheckView,
  WaiverGeneratedLinkView,
  WaiverRequestView,
  WaiverSelfApproverView,
} from '../../api/types';
import { Badge, type BadgeTone } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { Drawer } from '../../ui/Drawer';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Paginated } from '../../ui/Paginated';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage } from '../artifacts/format';
import { copyText } from '../product/copy';
import { formatTime } from './status';

export interface RunWaiversViewProps {
  projectId: string;
  runId: string;
}

function riskTone(level: string): BadgeTone {
  switch (level.toUpperCase()) {
    case 'CRITICAL':
      return 'danger';
    case 'HIGH':
      return 'warning';
    case 'MEDIUM':
      return 'accent';
    default:
      return 'neutral';
  }
}

function approvalLabel(
  approval: WaiverApprovalView | undefined,
  signed: boolean,
): string {
  if (approval?.status === 'signed' || signed) {
    return '已签署';
  }
  if (approval?.status === 'error') {
    return '审批失败';
  }
  if (approval?.status === 'partial') {
    return '部分审批';
  }
  return '待审批';
}

function approvalTone(
  approval: WaiverApprovalView | undefined,
  signed: boolean,
): BadgeTone {
  if (approval?.status === 'error') {
    return 'danger';
  }
  if (approval?.status === 'signed' || signed) {
    return 'success';
  }
  if (approval?.status === 'partial') {
    return 'accent';
  }
  return 'warning';
}

function CheckRow({ check }: { check: WaiverCheckView }) {
  return (
    <li className="flex gap-2">
      <span
        aria-hidden="true"
        className={
          check.tone === 'danger'
            ? 'text-[var(--danger)]'
            : 'text-[var(--warning)]'
        }
      >
        {check.tone === 'danger' ? '✕' : '!'}
      </span>
      <span className="min-w-0">
        <span className="break-words">{check.message}</span>
        {check.waiverIds.length > 0 ? (
          <span className="ml-2 font-mono text-xs text-[var(--text-muted)]">
            {check.waiverIds.join('、')}
          </span>
        ) : null}
      </span>
    </li>
  );
}

function WaiverDetail({ request }: { request: WaiverRequestView }) {
  return (
    <div className="space-y-4 text-sm">
      <dl className="space-y-3">
        <div>
          <dt className="text-xs text-[var(--text-muted)]">理由</dt>
          <dd className="break-words">{request.rationale || '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--text-muted)]">残余风险</dt>
          <dd className="break-words">{request.residual_risk || '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--text-muted)]">
            残余风险负责人
          </dt>
          <dd className="break-words">
            {request.residual_risk_owner || '—'}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--text-muted)]">批准人</dt>
          <dd className="break-words">
            {request.approved_by.length > 0
              ? request.approved_by.join('、')
              : '—'}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--text-muted)]">有效期</dt>
          <dd>{request.expires_at || '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-[var(--text-muted)]">
            补偿性验证
          </dt>
          <dd>
            {request.compensating_verification.length > 0 ? (
              <ul className="space-y-1">
                {request.compensating_verification.map((entry, index) => (
                  <li key={`${entry.type}-${index}`} className="break-words">
                    <span className="font-mono text-xs">
                      {entry.type || '—'}
                    </span>
                    ：{entry.description || '—'}
                    {entry.evidence_ref ? `（证据：${entry.evidence_ref}）` : ''}
                    {entry.schedule ? `（计划：${entry.schedule}）` : ''}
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
          <dd className="break-words">
            {request.remediation_plan
              ? `${request.remediation_plan.description || '—'}（目标：${
                  request.remediation_plan.target_date || '—'
                }）`
              : '—'}
          </dd>
        </div>
      </dl>
      <div>
        <p className="mb-1 text-xs font-medium text-[var(--text-muted)]">
          完整请求 JSON
        </p>
        <pre className="overflow-x-auto rounded-[var(--radius)] bg-[var(--surface-2)] p-3 font-mono text-xs leading-relaxed">
          {JSON.stringify(request.raw, null, 2)}
        </pre>
      </div>
    </div>
  );
}

interface ApprovalRow {
  employee_id: string;
  name: string;
}

function emptyApprovalRows(required: number): ApprovalRow[] {
  return Array.from({ length: required }, () => ({
    employee_id: '',
    name: '',
  }));
}

function SelfApprovalForm({
  request,
  pending,
  result,
  error,
  onSubmit,
}: {
  request: WaiverRequestView;
  pending: boolean;
  result: ApproveSelfDeclaredView | null;
  error: unknown;
  onSubmit: (
    approvers: WaiverSelfApproverView[],
    note: string,
  ) => void;
}) {
  const required = request.risk_level === 'CRITICAL' ? 2 : 1;
  const [rows, setRows] = useState<ApprovalRow[]>(() =>
    emptyApprovalRows(required),
  );
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const canSubmit =
    confirmed &&
    rows.every(
      (row) => row.employee_id.trim() !== '' && row.name.trim() !== '',
    );

  function updateRow(index: number, patch: Partial<ApprovalRow>): void {
    setRows((previous) =>
      previous.map((row, i) =>
        i === index ? { ...row, ...patch } : row,
      ),
    );
  }

  return (
    <form
      className="space-y-4 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSubmit || pending) {
          return;
        }
        onSubmit(
          rows.map((row) => ({
            employee_id: row.employee_id.trim(),
            name: row.name.trim(),
          })),
          note,
        );
      }}
    >
      <p className="text-xs text-[var(--text-muted)]">
        {required > 1
          ? `CRITICAL 豁免需要 ${required} 名不同审批人。`
          : '记录本次审批的工号和姓名。'}
        身份为自报，审计会标记 self_declared。
      </p>
      {rows.map((row, index) => {
        const employeeLabel =
          required > 1 ? `工号 ${index + 1}` : '工号';
        const nameLabel =
          required > 1 ? `姓名 ${index + 1}` : '姓名';
        return (
          <div
            key={index}
            className="space-y-2 rounded-[var(--radius)] border border-[var(--border)] p-3"
          >
            <p className="text-xs font-medium text-[var(--text-muted)]">
              审批人 {index + 1}
            </p>
            <div>
              <label
                htmlFor={`waiver-employee-${index}`}
                className="mb-1 block text-xs text-[var(--text-muted)]"
              >
                {employeeLabel}
              </label>
              <input
                id={`waiver-employee-${index}`}
                value={row.employee_id}
                onChange={(event) =>
                  updateRow(index, {
                    employee_id: event.target.value,
                  })
                }
                className="h-8 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-2 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor={`waiver-name-${index}`}
                className="mb-1 block text-xs text-[var(--text-muted)]"
              >
                {nameLabel}
              </label>
              <input
                id={`waiver-name-${index}`}
                value={row.name}
                onChange={(event) =>
                  updateRow(index, { name: event.target.value })
                }
                className="h-8 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-2 text-sm"
              />
            </div>
          </div>
        );
      })}
      <div>
        <label
          htmlFor="waiver-approval-note"
          className="mb-1 block text-xs text-[var(--text-muted)]"
        >
          备注（可选）
        </label>
        <textarea
          id="waiver-approval-note"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          rows={2}
          className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-sm"
        />
      </div>
      <label className="flex items-start gap-2 text-xs">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
          className="mt-0.5"
        />
        <span>已与相关人确认</span>
      </label>
      {error ? (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {apiErrorMessage(error, '审批失败')}
        </p>
      ) : null}
      {result ? (
        <div className="space-y-1 rounded-[var(--radius)] bg-[var(--surface-2)] p-3 text-sm">
          {result.status === 'sign_failed' ? (
            <p className="text-[var(--danger)]">
              审批失败：{result.error}
            </p>
          ) : (
            <>
              <p className="font-medium">
                审批完成：{result.waiver_id}
              </p>
              {result.status === 'signed' ? (
                <p className="text-[var(--success)]">G4 通过。</p>
              ) : null}
              {result.status === 'signed_gate_failed' ? (
                <>
                  <p className="text-[var(--warning)]">
                    已签署，但 G4 未通过：
                  </p>
                  <ul className="space-y-1 text-xs text-[var(--danger)]">
                    {result.gate.blockers.map((blocker) => (
                      <li key={blocker} className="break-words">
                        {blocker}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {result.status === 'signed_coverage_failed' ? (
                <p className="text-[var(--danger)]">
                  已签署，但 check-coverage 失败：
                  {result.coverage_error}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      <button
        type="submit"
        disabled={!canSubmit || pending}
        className="inline-flex h-8 items-center rounded-full bg-[var(--accent)] px-4 text-xs font-medium text-[var(--accent-ink)] disabled:opacity-50"
      >
        {pending ? '审批中…' : '确认审批'}
      </button>
    </form>
  );
}

export function RunWaiversView({
  projectId,
  runId,
}: RunWaiversViewProps) {
  const query = useQuery({
    queryKey: ['run-waivers', projectId, runId],
    queryFn: () => getRunWaivers(projectId, runId),
  });
  const [selected, setSelected] = useState<WaiverRequestView | null>(null);
  const [approvalTarget, setApprovalTarget] =
    useState<WaiverRequestView | null>(null);
  const [approvalResult, setApprovalResult] =
    useState<ApproveSelfDeclaredView | null>(null);
  const [copied, setCopied] = useState(false);
  const queryClient = useQueryClient();
  const [generated, setGenerated] = useState<
    Array<{ waiverId: string; links: WaiverGeneratedLinkView[] }>
  >([]);
  const [gateResult, setGateResult] = useState<GateCheckView | null>(null);

  const invalidateWaivers = (): void => {
    void queryClient.invalidateQueries({
      queryKey: ['run-waivers', projectId, runId],
    });
  };

  const generate = useMutation({
    mutationFn: (waiverId: string) =>
      getWaiverLinks(projectId, runId, waiverId),
    onSuccess: (result, waiverId) => {
      setGenerated((previous) => [
        ...previous.filter((group) => group.waiverId !== waiverId),
        { waiverId, links: result.links },
      ]);
      invalidateWaivers();
    },
  });

  const reset = useMutation({
    mutationFn: (waiverId: string) =>
      resetWaiverApprovals(projectId, runId, waiverId),
    onSuccess: () => {
      invalidateWaivers();
    },
  });

  const approve = useMutation({
    mutationFn: ({
      waiverId,
      approvers,
      note,
    }: {
      waiverId: string;
      approvers: WaiverSelfApproverView[];
      note: string;
    }) =>
      approveWaiverSelfDeclared(
        projectId,
        runId,
        waiverId,
        approvers,
        note,
      ),
    onSuccess: (result) => {
      setApprovalResult(result);
      invalidateWaivers();
    },
  });

  const rerun = useMutation({
    mutationFn: () => rerunGate(projectId, runId, 'G4'),
    onSuccess: (result) => {
      setGateResult(result);
    },
  });

  if (query.isPending) {
    return <Spinner label="加载豁免" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '豁免加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const data = query.data;
  if (!data || !data.exists) {
    return (
      <EmptyState
        title="暂无待签豁免"
        description="该运行没有 waiver-requests.json 或已签豁免。存在 N/A 提案时会在这里显示待签清单。"
      />
    );
  }

  const { counts, ledger, checks, requests, reviewOnly, command, signed } =
    data;
  const approvalFor = (
    request: WaiverRequestView,
  ): WaiverApprovalView | undefined =>
    data.approval?.[request.waiver_id];

  async function copyCommand(): Promise<void> {
    const ok = await copyText(command.lines.join('\n'));
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  }

  return (
    <div className="space-y-4">
      <Card title="豁免汇总">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <span className="font-semibold">{counts.total} 条请求</span>
          <span
            className={
              counts.pending > 0
                ? 'text-[var(--warning)]'
                : 'text-[var(--text-muted)]'
            }
          >
            待签 {counts.pending}
          </span>
          <span className="text-[var(--success)]">已签 {counts.signed}</span>
          {Object.entries(counts.byRisk).map(([risk, count]) => (
            <Badge key={risk} tone={riskTone(risk)}>
              {risk} {count}
            </Badge>
          ))}
        </div>
        {ledger ? (
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            台账 {ledger.total} 条义务 · 已覆盖 {ledger.covered} · N/A 提案{' '}
            {ledger.notApplicableProposed} · 未覆盖 {ledger.uncovered}
          </p>
        ) : null}
        {signed.exists ? (
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            已签产物 {signed.total} 条
            {signed.signedAt ? `，签署于 ${formatTime(signed.signedAt)}` : ''}
          </p>
        ) : null}
        <p className="mt-2 text-xs text-[var(--text-muted)]">
          {data.linkEnabled
            ? 'TP 登录后可生成一次性审批链接；批准人确认后由控制台完成签名与 G4。'
            : '可在豁免清单中录入工号与姓名完成审批；签名与 G4 由控制台进程执行，审计标记为 self_declared。'}
        </p>
      </Card>

      {generated.length > 0 || generate.isError ? (
        <Card title="审批链接">
          {generate.isError ? (
            <p role="alert" className="mb-3 text-sm text-[var(--danger)]">
              {apiErrorMessage(generate.error, '生成审批链接失败')}
            </p>
          ) : null}
          <div className="space-y-4">
            {generated.map((group) => (
              <div key={group.waiverId}>
                <p className="text-xs font-medium text-[var(--text-muted)]">
                  {group.waiverId} · 一次性链接
                </p>
                <div className="mt-1 space-y-2">
                  {group.links.map((link) => (
                    <div key={link.link_id} className="flex gap-2">
                      <input
                        readOnly
                        aria-label={`审批链接 ${group.waiverId}`}
                        value={link.url}
                        className="min-w-0 flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          void copyText(link.url);
                        }}
                        className="inline-flex h-8 shrink-0 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
                      >
                        复制
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-[var(--text-muted)]">
            链接只显示一次；重新生成会撤销该豁免未使用的旧链接。
          </p>
        </Card>
      ) : null}

      {reset.isError ? (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {apiErrorMessage(reset.error, '重置审批失败')}
        </p>
      ) : null}

      {checks.length > 0 ? (
        <Card title="预检提示">
          <Paginated
            items={checks}
            resetKey={`${projectId}/${runId}`}
            renderItems={(pageItems) => (
              <ul className="space-y-2 text-sm">
                {pageItems.map((check) => (
                  <CheckRow key={check.id} check={check} />
                ))}
              </ul>
            )}
          />
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            预检只做提示，权威结论以 approve-waiver 与 G4 为准。
          </p>
        </Card>
      ) : null}

      <Card
        title="豁免清单"
        actions={
          <span className="text-xs text-[var(--text-muted)]">
            点击「查看」核对完整请求
          </span>
        }
      >
        <Paginated
          items={requests}
          resetKey={`${projectId}/${runId}`}
          renderItems={(pageRequests) => (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[920px] text-sm">
                <thead>
                  <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--text-muted)]">
                    <th className="py-2 pr-3 font-medium">风险</th>
                    <th className="py-2 pr-3 font-medium">义务</th>
                    <th className="py-2 pr-3 font-medium">理由</th>
                    <th className="py-2 pr-3 font-medium">残余风险</th>
                    <th className="py-2 pr-3 font-medium">批准人</th>
                    <th className="py-2 pr-3 font-medium">有效期</th>
                    <th className="py-2 pr-3 font-medium">状态</th>
                    <th className="py-2 font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pageRequests.map((request, index) => (
                <tr
                  key={
                    request.waiver_id ||
                    `${request.obligation_id}-${index}`
                  }
                  className="border-b border-[var(--border)] last:border-b-0 align-top"
                >
                  <td className="py-2.5 pr-3">
                    <Badge tone={riskTone(request.risk_level)}>
                      {request.risk_level || '—'}
                    </Badge>
                  </td>
                  <td className="py-2.5 pr-3">
                    <span className="font-mono text-xs text-[var(--text-muted)]">
                      {request.obligation_id || '—'}
                    </span>
                  </td>
                  <td className="max-w-[280px] py-2.5 pr-3">
                    <span className="line-clamp-2 break-words">
                      {request.rationale || '—'}
                    </span>
                  </td>
                  <td className="max-w-[220px] py-2.5 pr-3">
                    <span className="line-clamp-2 break-words">
                      {request.residual_risk || '—'}
                    </span>
                    <span className="mt-0.5 block text-xs text-[var(--text-muted)]">
                      {request.residual_risk_owner || '—'}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 break-words">
                    {request.approved_by.length > 0
                      ? request.approved_by.join('、')
                      : '—'}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-3 text-xs">
                    {request.expires_at || '—'}
                  </td>
                  <td className="py-2.5 pr-3">
                    <Badge
                      tone={approvalTone(
                        approvalFor(request),
                        request.signed,
                      )}
                    >
                      {approvalLabel(
                        approvalFor(request),
                        request.signed,
                      )}
                    </Badge>
                    {approvalFor(request)?.approvals.length ? (
                      <span className="mt-0.5 block text-xs text-[var(--text-muted)]">
                        {approvalFor(request)
                          ?.approvals.map((item) => item.name)
                          .join('、')}
                      </span>
                    ) : null}
                    {approvalFor(request)?.activeLinkCount ? (
                      <span className="mt-0.5 block text-xs text-[var(--text-muted)]">
                        有效链接 {approvalFor(request)?.activeLinkCount}
                      </span>
                    ) : null}
                  </td>
                  <td className="py-2.5">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        aria-label={`查看 ${request.waiver_id}`}
                        onClick={() => setSelected(request)}
                        className="text-xs font-medium text-[var(--accent-ink)] hover:underline"
                      >
                        查看
                      </button>
                      {!data.linkEnabled && !request.signed ? (
                        <button
                          type="button"
                          aria-label={`录入审批 ${
                            request.waiver_id ||
                            request.obligation_id
                          }`}
                          onClick={() => {
                            setSelected(null);
                            setApprovalResult(null);
                            approve.reset();
                            setApprovalTarget(request);
                          }}
                          className="text-xs font-medium text-[var(--accent-ink)] hover:underline"
                        >
                          录入审批
                        </button>
                      ) : null}
                      {data.linkEnabled && !request.signed ? (
                        <button
                          type="button"
                          onClick={() => generate.mutate(request.waiver_id)}
                          disabled={generate.isPending}
                          className="text-xs font-medium text-[var(--accent-ink)] hover:underline disabled:opacity-50"
                        >
                          生成审批链接
                        </button>
                      ) : null}
                      {data.linkEnabled &&
                      approvalFor(request)?.status === 'error' ? (
                        <button
                          type="button"
                          onClick={() => {
                            if (
                              window.confirm('重置该豁免的审批记录？')
                            ) {
                              reset.mutate(request.waiver_id);
                            }
                          }}
                          className="text-xs font-medium text-[var(--danger)] hover:underline"
                        >
                          重置审批
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        />
      </Card>

      {reviewOnly.length > 0 ? (
        <Card title="仅需评审确认的 N/A">
          <Paginated
            items={reviewOnly}
            resetKey={`${projectId}/${runId}`}
            renderItems={(pageItems) => (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--text-muted)]">
                      <th className="py-2 pr-3 font-medium">风险</th>
                      <th className="py-2 pr-3 font-medium">义务</th>
                      <th className="py-2 pr-3 font-medium">覆盖项</th>
                      <th className="py-2 font-medium">问题 / 理由</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageItems.map((item) => (
                  <tr
                    key={item.obligationId}
                    className="border-b border-[var(--border)] last:border-b-0 align-top"
                  >
                    <td className="py-2.5 pr-3">
                      <Badge tone={riskTone(item.riskLevel)}>
                        {item.riskLevel || '—'}
                      </Badge>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-[var(--text-muted)]">
                      {item.obligationId || '—'}
                    </td>
                    <td className="py-2.5 pr-3">{item.coverageItem || '—'}</td>
                    <td className="py-2.5 break-words">
                      {item.question || '—'}
                      {item.rationale ? (
                        <span className="mt-0.5 block text-xs text-[var(--text-muted)]">
                          {item.rationale}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          />
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            这些 N/A 不在 waiver-requests.json 中，仍由独立评审确认。
          </p>
        </Card>
      ) : null}

      <Card title="G4">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => rerun.mutate()}
              disabled={rerun.isPending}
              className="inline-flex h-8 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
            >
              {rerun.isPending ? '检查中…' : '重新检查 G4'}
            </button>
            {gateResult ? (
              <Badge
                tone={
                  gateResult.status === 'pass' ? 'success' : 'danger'
                }
              >
                {gateResult.status}
              </Badge>
            ) : null}
          </div>
          {gateResult && gateResult.blockers.length > 0 ? (
            <ul className="mt-2 space-y-1 text-xs text-[var(--danger)]">
              {gateResult.blockers.map((blocker) => (
                <li key={blocker} className="break-words">
                  {blocker}
                </li>
              ))}
            </ul>
          ) : null}
          {rerun.isError ? (
            <p role="alert" className="mt-2 text-xs text-[var(--danger)]">
              {apiErrorMessage(rerun.error, 'G4 检查失败')}
            </p>
          ) : null}
        </Card>

      <Card
        title="签署命令"
        actions={
          <button
            type="button"
            onClick={() => {
              void copyCommand();
            }}
            className="inline-flex h-8 items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            {copied ? '已复制' : '复制签署命令'}
          </button>
        }
      >
        <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-[var(--radius)] bg-[var(--surface-2)] p-3 font-mono text-xs leading-relaxed">
          {command.lines.join('\n')}
        </pre>
        <ul className="mt-3 space-y-1 text-xs text-[var(--text-muted)]">
          {command.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
        {command.instructionsPath ? (
          <p className="mt-2 break-all text-xs text-[var(--text-muted)]">
            操作说明：
            <span className="font-mono">{command.instructionsPath}</span>
          </p>
        ) : null}
      </Card>

      {data.warnings.length > 0 ? (
        <Card title="读取提示">
          <ul className="space-y-1 text-xs text-[var(--warning)]">
            {data.warnings.map((warning) => (
              <li key={warning} className="break-words">
                {warning}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Drawer
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={
          selected
            ? `${selected.waiver_id || '豁免'} · ${selected.obligation_id}`
            : '豁免详情'
        }
      >
        {selected ? <WaiverDetail request={selected} /> : null}
      </Drawer>

      <Drawer
        open={approvalTarget !== null}
        onClose={() => setApprovalTarget(null)}
        title={
          approvalTarget
            ? `审批 ${
                approvalTarget.waiver_id ||
                approvalTarget.obligation_id
              }`
            : '录入审批'
        }
      >
        {approvalTarget ? (
          <SelfApprovalForm
            key={
              approvalTarget.waiver_id ||
              approvalTarget.obligation_id
            }
            request={approvalTarget}
            pending={approve.isPending}
            result={approvalResult}
            error={approve.error}
            onSubmit={(approvers, note) => {
              approve.mutate({
                waiverId:
                  approvalTarget.waiver_id ||
                  approvalTarget.obligation_id,
                approvers,
                note,
              });
            }}
          />
        ) : null}
      </Drawer>
    </div>
  );
}
