import { useQuery } from '@tanstack/react-query';
import { getCapabilities } from '../../api/endpoints';
import { DataTable } from '../../ui/DataTable';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { PageHeader } from '../../ui/PageHeader';
import { Spinner } from '../../ui/Spinner';
import { readSkills } from './capabilities';
import type { SkillSummary } from './capabilities';

const COLUMNS = [
  {
    key: 'id',
    header: '技能',
    render: (skill: SkillSummary) => (
      <span className="whitespace-nowrap font-mono text-[11px]">
        {skill.id}
      </span>
    ),
  },
  {
    key: 'category',
    header: '类别',
    render: (skill: SkillSummary) => (
      <span className="whitespace-nowrap text-[12.5px]">{skill.category}</span>
    ),
  },
  {
    key: 'phases',
    header: '适用阶段',
    render: (skill: SkillSummary) =>
      skill.phases.length > 0 ? skill.phases.join('、') : '—',
  },
  { key: 'description', header: '说明' },
  {
    key: 'methods',
    header: '方法数',
    render: (skill: SkillSummary) => (
      <span className="tabular-nums">{skill.methods.length}</span>
    ),
  },
];

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载技能目录失败';
}

export function SkillsCatalogPage() {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['capabilities'],
    queryFn: getCapabilities,
  });
  const skills = data ? readSkills(data.skills) : [];

  return (
    <div>
      <PageHeader
        title="技能目录"
        description="查看技能适用的阶段、说明与依赖的设计方法。"
      />

      {isPending ? <Spinner /> : null}

      {error ? (
        <ErrorState message={errorMessage(error)} retry={() => void refetch()} />
      ) : null}

      {data ? (
        skills.length === 0 ? (
          <EmptyState
            title="暂无技能"
            description="后端未返回任何技能配置。"
          />
        ) : (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-[var(--text-muted)]">
              共 {skills.length} 个技能，已收录 {data.methods.length} 种设计方法
            </p>
            <DataTable
              columns={COLUMNS}
              rows={skills}
              getKey={(skill) => skill.id}
            />
          </div>
        )
      ) : null}
    </div>
  );
}
