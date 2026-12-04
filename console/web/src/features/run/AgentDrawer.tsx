import type { ReactNode } from 'react';
import type { AgentView } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Drawer } from '../../ui/Drawer';
import { formatTime, statusLabel, statusTone } from './status';

function ChipList({ items }: { items: string[] }) {
  if (items.length === 0) {
    return <p className="text-sm text-[var(--text-muted)]">暂无</p>;
  }
  return (
    <ul role="list" className="flex flex-wrap gap-1.5">
      {items.map((item) => (
        <li key={item}>
          <Badge>{item}</Badge>
        </li>
      ))}
    </ul>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-[var(--text-muted)]">{label}</dt>
      <dd className="break-words font-medium">{children}</dd>
    </div>
  );
}

export interface AgentDrawerProps {
  agent: AgentView | null;
  open: boolean;
  onClose: () => void;
}

export function AgentDrawer({ agent, open, onClose }: AgentDrawerProps) {
  const skills = agent && Array.isArray(agent.skills) ? agent.skills : [];
  const ruleScopes =
    agent && Array.isArray(agent.ruleScopes) ? agent.ruleScopes : [];
  const outputs = agent && Array.isArray(agent.outputs) ? agent.outputs : [];
  const hasModules =
    agent &&
    typeof agent.modulesTotal === 'number' &&
    agent.modulesTotal > 0;
  const finished =
    agent && typeof agent.modulesFinished === 'number'
      ? agent.modulesFinished
      : 0;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={agent ? `${agent.phase} ${agent.name}` : '代理详情'}
    >
      {agent ? (
        <div className="space-y-5 text-sm">
          <section>
            <h3 className="mb-2 text-sm font-semibold">基本信息</h3>
            <dl className="grid gap-3 sm:grid-cols-2">
              <Field label="代理 ID">{agent.agentId || '—'}</Field>
              <Field label="阶段">{agent.phase}</Field>
              <Field label="角色">{agent.role || '—'}</Field>
              <Field label="状态">
                <Badge tone={statusTone(agent.status)}>
                  {statusLabel(agent.status)}
                </Badge>
              </Field>
              <Field label="当前任务">{agent.currentTask || '状态未知'}</Field>
              <Field label="模块进度">
                {hasModules
                  ? `${finished}/${agent.modulesTotal}`
                  : '状态未知'}
              </Field>
              {agent.startedAt ? (
                <Field label="开始时间">{formatTime(agent.startedAt)}</Field>
              ) : null}
              {agent.finishedAt ? (
                <Field label="完成时间">{formatTime(agent.finishedAt)}</Field>
              ) : null}
            </dl>
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold">技能</h3>
            <ChipList items={skills} />
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold">规则作用域</h3>
            <ChipList items={ruleScopes} />
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold">产出</h3>
            {outputs.length === 0 ? (
              <p className="text-[var(--text-muted)]">暂无产出</p>
            ) : (
              <ul role="list" className="space-y-1">
                {outputs.map((output) => (
                  <li key={output} className="break-words font-mono text-xs">
                    {output}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </Drawer>
  );
}
