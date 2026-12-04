import type { AgentView } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { statusLabel, statusTone } from './status';

export interface AgentsBoardProps {
  agents: AgentView[];
  onSelect: (agent: AgentView) => void;
}

export function AgentsBoard({ agents, onSelect }: AgentsBoardProps) {
  return (
    <ul
      role="list"
      aria-label="代理看板"
      className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
    >
      {agents.map((agent, index) => {
        const skills = Array.isArray(agent.skills) ? agent.skills : [];
        const ruleScopes = Array.isArray(agent.ruleScopes)
          ? agent.ruleScopes
          : [];
        const outputs = Array.isArray(agent.outputs) ? agent.outputs : [];
        const hasModules =
          typeof agent.modulesTotal === 'number' && agent.modulesTotal > 0;
        const finished =
          typeof agent.modulesFinished === 'number' ? agent.modulesFinished : 0;

        return (
          <li key={agent.agentId || `${agent.phase}-${index}`}>
            <button
              type="button"
              aria-label={`${agent.phase} ${agent.name}`}
              onClick={() => onSelect(agent)}
              className="flex h-full w-full flex-col rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3 text-left transition-colors hover:bg-[var(--surface-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-medium">
                  {agent.phase}
                </span>
                <Badge tone={statusTone(agent.status)}>
                  {statusLabel(agent.status)}
                </Badge>
              </span>
              <span className="mt-1 block text-sm font-semibold">
                {agent.name}
              </span>
              <span className="block text-xs text-[var(--text-muted)]">
                {agent.role || '—'}
              </span>
              <span className="mt-2 block text-xs">
                当前任务：
                <span>{agent.currentTask || '状态未知'}</span>
              </span>
              {hasModules ? (
                <span className="block text-xs">
                  模块进度：
                  <span>{`${finished}/${agent.modulesTotal}`}</span>
                </span>
              ) : null}
              <span className="mt-2 flex flex-wrap gap-1">
                {skills.map((skill) => (
                  <Badge key={`skill-${skill}`} tone="accent">
                    {skill}
                  </Badge>
                ))}
                {ruleScopes.map((scope) => (
                  <Badge key={`scope-${scope}`}>{scope}</Badge>
                ))}
              </span>
              <span className="mt-2 block text-xs text-[var(--text-muted)]">
                产出 {outputs.length} 项
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
