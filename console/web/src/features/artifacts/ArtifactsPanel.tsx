import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getArtifacts } from '../../api/endpoints';
import type { ArtifactEntry } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { ARTIFACT_KINDS, findArtifactKind } from './artifactKinds';
import type { ArtifactRenderKind } from './artifactKinds';
import { RawJsonToggle } from './RawJsonToggle';
import { RequirementsView } from './RequirementsView';
import { StrategyView } from './StrategyView';
import { TestPointsView } from './TestPointsView';
import { TestCasesView } from './TestCasesView';
import { WorkflowPlanView } from './WorkflowPlanView';
import { ImportReportView, LegacyMappingView } from './ImportReportView';
import { ExecutionReportView } from './ExecutionReportView';
import { PreflightReportView } from './PreflightReportView';
import { FlakeReportView } from './FlakeReportView';
import { AutomationReviewView } from './AutomationReviewView';
import { AutomationChangeView } from './AutomationChangeView';
import { AutomationDesignView } from './AutomationDesignView';
import { AutomationPlanView } from './AutomationPlanView';
import { CodeManifestView } from './CodeManifestView';
import { EnvironmentProfileView } from './EnvironmentProfileView';
import { AutomationCoverageView } from './AutomationCoverageView';
import { apiErrorMessage } from './format';

export interface ArtifactsPanelProps {
  projectId: string;
  runId: string;
  initialType?: string;
}

interface Rail {
  kind: ArtifactRenderKind;
  label: string;
  count: number;
  entry: ArtifactEntry | undefined;
}

function ArtifactRenderer({
  kind,
  projectId,
  runId,
}: {
  kind: ArtifactRenderKind;
  projectId: string;
  runId: string;
}) {
  switch (kind) {
    case 'requirements':
      return <RequirementsView projectId={projectId} runId={runId} />;
    case 'strategy':
      return <StrategyView projectId={projectId} runId={runId} />;
    case 'test_points':
      return <TestPointsView projectId={projectId} runId={runId} />;
    case 'test_cases':
      return <TestCasesView projectId={projectId} runId={runId} />;
    case 'workflow_plan':
      return <WorkflowPlanView projectId={projectId} runId={runId} />;
    case 'import_report':
      return <ImportReportView projectId={projectId} runId={runId} />;
    case 'legacy_mapping':
      return <LegacyMappingView projectId={projectId} runId={runId} />;
    case 'preflight_report':
      return <PreflightReportView projectId={projectId} runId={runId} />;
    case 'execution_report':
      return <ExecutionReportView projectId={projectId} runId={runId} />;
    case 'flake_report':
      return <FlakeReportView projectId={projectId} runId={runId} />;
    case 'automation_review':
      return <AutomationReviewView projectId={projectId} runId={runId} />;
    case 'automation_change':
      return <AutomationChangeView projectId={projectId} runId={runId} />;
    case 'automation_design':
      return <AutomationDesignView projectId={projectId} runId={runId} />;
    case 'automation_plan':
    case 'automation_plan_incremental':
      return <AutomationPlanView projectId={projectId} runId={runId} />;
    case 'code_manifest':
      return <CodeManifestView projectId={projectId} runId={runId} />;
    case 'environment_profile':
      return <EnvironmentProfileView projectId={projectId} runId={runId} />;
    case 'automation_coverage':
      return <AutomationCoverageView projectId={projectId} runId={runId} />;
    default:
      return (
        <EmptyState
          title="暂不支持人话视图"
          description="该产物类型暂无专用渲染器，请切换到 JSON 查看原始产物。"
        />
      );
  }
}

export interface ArtifactPreviewProps {
  projectId: string;
  runId: string;
  kind: ArtifactRenderKind;
  artifactKey: string;
}

/** Render one artifact with the existing read/JSON switch. */
export function ArtifactPreview({
  projectId,
  runId,
  kind,
  artifactKey,
}: ArtifactPreviewProps) {
  return (
    <RawJsonToggle projectId={projectId} runId={runId} artifactKey={artifactKey}>
      <ArtifactRenderer kind={kind} projectId={projectId} runId={runId} />
    </RawJsonToggle>
  );
}

function buildRails(items: ArtifactEntry[]): Rail[] {
  return ARTIFACT_KINDS.map((def) => {
    const entries = items.filter(
      (item) => item.artifactType === def.artifactType,
    );
    const canonical = entries.find(
      (item) =>
        item.file === def.canonicalFile || item.key === def.canonicalFile,
    );
    return {
      kind: def.kind,
      label: def.label,
      count: entries.length,
      entry: canonical ?? entries[0],
    };
  }).filter((rail) => rail.count > 0);
}

export function ArtifactsPanel({
  projectId,
  runId,
  initialType,
}: ArtifactsPanelProps) {
  const query = useQuery({
    queryKey: ['artifacts', projectId, runId],
    queryFn: () => getArtifacts(projectId, runId),
  });
  const [selected, setSelected] = useState<ArtifactRenderKind | undefined>(
    () => findArtifactKind(initialType)?.kind,
  );

  const rails = useMemo(
    () => buildRails(query.data?.items ?? []),
    [query.data],
  );

  if (query.isPending) {
    return <Spinner label="加载产物清单" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '产物清单加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }
  if (rails.length === 0) {
    return (
      <EmptyState
        title="暂无产物"
        description="该运行尚未产出可浏览的产物。"
      />
    );
  }

  const active = rails.find((rail) => rail.kind === selected) ?? rails[0];

  return (
    <div className="flex min-w-0 flex-col gap-4 lg:flex-row">
      <nav aria-label="产物类型" className="shrink-0 lg:w-44">
        <ul className="flex flex-wrap gap-1.5 lg:flex-col">
          {rails.map((rail) => {
            const isActive = rail.kind === active.kind;
            return (
              <li key={rail.kind}>
                <button
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setSelected(rail.kind)}
                  className={[
                    'flex w-full items-center justify-between gap-2 rounded-[var(--radius)] border px-3 py-2 text-sm transition-colors',
                    isActive
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                      : 'border-transparent text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]',
                  ].join(' ')}
                >
                  <span>{rail.label}</span>
                  <Badge tone={isActive ? 'accent' : 'neutral'}>
                    <span aria-hidden="true">{rail.count}</span>
                  </Badge>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="min-w-0 flex-1">
        <RawJsonToggle
          projectId={projectId}
          runId={runId}
          artifactKey={active.entry?.key}
        >
          <ArtifactRenderer
            kind={active.kind}
            projectId={projectId}
            runId={runId}
          />
        </RawJsonToggle>
      </div>
    </div>
  );
}
