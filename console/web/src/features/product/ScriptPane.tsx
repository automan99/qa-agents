import { useQuery } from '@tanstack/react-query';
import { getProductScript } from '../../api/endpoints';
import type { ProductScriptLink } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { CodeBlock } from './CodeBlock';
import { copyText } from './copy';

export interface ScriptPaneProps {
  requirement: string;
  script: ProductScriptLink | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载脚本失败';
}

export function ScriptPane({ requirement, script }: ScriptPaneProps) {
  const query = useQuery({
    queryKey: ['product-script', requirement, script?.path ?? 'none'],
    queryFn: () => getProductScript(requirement, script?.path ?? ''),
    enabled: script !== null,
  });

  if (script === null) {
    return (
      <EmptyState
        title="该用例没有关联脚本"
        description="同目录下没有匹配的 test_<case_code>.py。"
      />
    );
  }
  if (query.isPending) {
    return <Spinner label="加载脚本" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={errorMessage(query.error)}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }
  const data = query.data;
  if (!data) {
    return null;
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-all font-mono text-[11.5px] text-[var(--text-muted)]">
          {data.path}
        </span>
        {data.inferred ? <Badge tone="warning">按命名推断</Badge> : null}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            void copyText(data.path);
          }}
        >
          复制路径
        </Button>
      </div>
      {data.binary ? (
        <EmptyState title="无法预览二进制文件" />
      ) : null}
      {data.truncated ? (
        <p className="text-[12px] text-[var(--warning)]">
          文件过大，仅显示前 512KB
        </p>
      ) : null}
      {data.text !== null ? (
        <CodeBlock code={data.text} language="python" />
      ) : null}
    </div>
  );
}
