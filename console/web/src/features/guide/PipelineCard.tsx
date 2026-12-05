import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { FlowDiagram } from './FlowDiagram';
import type { Pipeline } from './FlowDiagram';

interface PipelineMeta {
  title: string;
  input: string;
  output: string;
}

const PIPELINE_META: Record<string, PipelineMeta> = {
  'first-design': {
    title: '首次设计',
    input: '需求文档与业务规则',
    output: '验收测试设计文档',
  },
  change: {
    title: '变更设计',
    input: '变更文档与既有基线',
    output: '增量变更集与回归报告',
  },
};

export interface PipelineCardProps {
  pipeline: Pipeline;
}

export function PipelineCard({ pipeline }: PipelineCardProps) {
  const meta = PIPELINE_META[pipeline.id];
  const title = meta?.title ?? pipeline.id;

  return (
    <Card
      title={title}
      actions={
        <Badge tone="accent">{pipeline.phases.length} 个阶段</Badge>
      }
    >
      <p className="mb-3 text-sm text-[var(--text-muted)]">
        {pipeline.description || '暂无描述'}
      </p>
      <dl className="mb-4 grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
        <div className="rounded-[var(--radius)] bg-[var(--surface-muted)] px-3 py-2">
          <dt className="text-xs text-[var(--text-muted)]">输入</dt>
          <dd className="mt-0.5">{meta?.input ?? '—'}</dd>
        </div>
        <div className="rounded-[var(--radius)] bg-[var(--surface-muted)] px-3 py-2">
          <dt className="text-xs text-[var(--text-muted)]">输出</dt>
          <dd className="mt-0.5">{meta?.output ?? '—'}</dd>
        </div>
        <div className="rounded-[var(--radius)] bg-[var(--surface-muted)] px-3 py-2">
          <dt className="text-xs text-[var(--text-muted)]">阶段数</dt>
          <dd className="mt-0.5">{pipeline.phases.length}</dd>
        </div>
      </dl>
      <FlowDiagram phases={pipeline.phases} />
    </Card>
  );
}
