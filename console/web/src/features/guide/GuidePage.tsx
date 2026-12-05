import { useQuery } from '@tanstack/react-query';
import { ArrowRight, BookOpen, ListChecks, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { getCapabilities } from '../../api/endpoints';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { PipelineTrack } from './PipelineTrack';
import { PIPELINE_ORDER, uniqueGates } from './guideData';

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载能力信息失败';
}

function scrollToPipelines() {
  document
    .getElementById('pipelines')
    ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function GuidePage() {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['capabilities'],
    queryFn: getCapabilities,
  });

  const phaseCount =
    data?.pipelines.reduce((total, pipeline) => total + pipeline.phases.length, 0) ??
    0;
  const gateCount = data
    ? new Set(data.pipelines.flatMap((pipeline) => uniqueGates(pipeline.phases)))
        .size
    : 0;
  const pipelines = data
    ? [...data.pipelines].sort(
        (a, b) =>
          (PIPELINE_ORDER[a.id] ?? Number.MAX_SAFE_INTEGER) -
          (PIPELINE_ORDER[b.id] ?? Number.MAX_SAFE_INTEGER),
      )
    : [];

  return (
    <div>
      {isPending ? <Spinner /> : null}

      {error ? (
        <ErrorState message={errorMessage(error)} retry={() => void refetch()} />
      ) : null}

      {data ? (
        data.pipelines.length === 0 ? (
          <EmptyState
            title="暂无可用流水线"
            description="后端未返回任何流水线定义，请检查编排配置。"
          />
        ) : (
          <div>
            <section className="pt-2">
              <h1 className="max-w-[780px] text-[46px] font-semibold leading-[1.1] tracking-[-0.045em]">
                从需求文档
                <br />
                到可评审的验收测试设计。
              </h1>
              <p className="mt-4 max-w-[600px] text-[15px] leading-relaxed text-[var(--text-muted)]">
                ATD 用两条流水线组织代理、规则与覆盖义务，在每次发布前留下完整证据。只做设计与保障，不生成、也不执行测试代码。
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-2.5">
                <Link
                  to="/runs"
                  className="inline-flex h-10 items-center rounded-full bg-[var(--accent)] px-5 text-[13px] font-medium text-white shadow-[0_1px_2px_rgba(0,0,0,0.12)] transition-[filter] hover:brightness-110"
                >
                  查看运行
                </Link>
                <button
                  type="button"
                  onClick={scrollToPipelines}
                  className="inline-flex h-10 items-center rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-5 text-[13px] font-medium transition-colors hover:bg-[var(--surface-muted)]"
                >
                  了解流水线
                </button>
              </div>

              <div className="mt-8 flex flex-wrap items-center gap-4 text-[12.5px] text-[var(--text-muted)]">
                <span>
                  <b className="font-medium text-[var(--text)]">
                    {data.pipelines.length}
                  </b>{' '}
                  条流水线
                </span>
                <span className="h-3 w-px bg-[var(--border-strong)]" />
                <span>
                  <b className="font-medium text-[var(--text)]">
                    {phaseCount}
                  </b>{' '}
                  个阶段
                </span>
                <span className="h-3 w-px bg-[var(--border-strong)]" />
                <span>
                  <b className="font-medium text-[var(--text)]">{gateCount}</b>{' '}
                  道门禁
                </span>
                <span className="h-3 w-px bg-[var(--border-strong)]" />
                <span>
                  <b className="font-medium text-[var(--text)]">
                    {data.agents.length}
                  </b>{' '}
                  个代理
                </span>
              </div>
            </section>

            <div id="pipelines" className="mt-7 flex flex-col gap-5">
              {pipelines.map((pipeline) => (
                <PipelineTrack key={pipeline.id} pipeline={pipeline} />
              ))}
            </div>

            <section className="mt-5 overflow-hidden rounded-[18px] border border-[var(--border)] bg-[var(--surface)]">
              <Link
                to="/agents"
                className="flex items-center gap-3 border-t border-[var(--border)] px-5 py-4 transition-colors first:border-t-0 hover:bg-[var(--surface-muted)]"
              >
                <Users aria-hidden="true" size={16} strokeWidth={1.6} className="text-[var(--text-muted)]" />
                <span className="text-[13.5px] font-medium">代理</span>
                <span className="text-[11.5px] text-[var(--text-faint)]">
                  每条流水线的执行者与分工
                </span>
                <span className="ml-auto text-[12.5px] text-[var(--text-muted)]">
                  {data.agents.length}
                </span>
                <ArrowRight aria-hidden="true" size={14} strokeWidth={1.6} className="text-[var(--text-faint)]" />
              </Link>
              <Link
                to="/skills"
                className="flex items-center gap-3 border-t border-[var(--border)] px-5 py-4 transition-colors hover:bg-[var(--surface-muted)]"
              >
                <BookOpen aria-hidden="true" size={16} strokeWidth={1.6} className="text-[var(--text-muted)]" />
                <span className="text-[13.5px] font-medium">技能</span>
                <span className="text-[11.5px] text-[var(--text-faint)]">
                  阶段内部执行的过程性能力
                </span>
                <span className="ml-auto text-[12.5px] text-[var(--text-muted)]">
                  {data.skills.length}
                </span>
                <ArrowRight aria-hidden="true" size={14} strokeWidth={1.6} className="text-[var(--text-faint)]" />
              </Link>
              <Link
                to="/rules"
                className="flex items-center gap-3 border-t border-[var(--border)] px-5 py-4 transition-colors hover:bg-[var(--surface-muted)]"
              >
                <ListChecks aria-hidden="true" size={16} strokeWidth={1.6} className="text-[var(--text-muted)]" />
                <span className="text-[13.5px] font-medium">规则</span>
                <span className="text-[11.5px] text-[var(--text-faint)]">
                  全局、领域与项目覆盖层
                </span>
                <span className="ml-auto text-[12.5px] text-[var(--text-muted)]">
                  {data.rulesSummary.total}
                </span>
                <ArrowRight aria-hidden="true" size={14} strokeWidth={1.6} className="text-[var(--text-faint)]" />
              </Link>
            </section>

            <p className="mt-6 text-[11.5px] leading-relaxed text-[var(--text-faint)]">
              ATD 只在设计侧工作：解析文档、生成设计资产、校验门禁与覆盖义务，不生成也不执行测试代码。
            </p>
          </div>
        )
      ) : null}
    </div>
  );
}
