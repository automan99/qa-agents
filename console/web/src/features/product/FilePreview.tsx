import { useQuery } from '@tanstack/react-query';
import { getProductFile } from '../../api/endpoints';
import type { ProductFileKind } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { CodeBlock } from './CodeBlock';
import { MarkdownPreview } from './MarkdownPreview';

export interface FilePreviewProps {
  kind: ProductFileKind;
  path: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : '加载文件失败';
}

function renderText(path: string, text: string) {
  if (path.endsWith('.md')) {
    return <MarkdownPreview source={text} />;
  }
  if (path.endsWith('.json')) {
    try {
      return (
        <CodeBlock code={JSON.stringify(JSON.parse(text), null, 2)} language="text" />
      );
    } catch {
      return (
        <pre className="whitespace-pre-wrap font-mono text-[11.5px]">
          {text}
        </pre>
      );
    }
  }
  return (
    <pre className="whitespace-pre-wrap font-mono text-[11.5px]">{text}</pre>
  );
}

export function FilePreview({ kind, path }: FilePreviewProps) {
  const query = useQuery({
    queryKey: ['product-file', kind, path],
    queryFn: () => getProductFile(kind, path),
  });

  if (query.isPending) {
    return <Spinner label="加载文件" />;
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
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-all font-mono text-[11.5px] text-[var(--text-muted)]">
          {data.path}
        </span>
        {data.truncated ? <Badge tone="warning">已截断</Badge> : null}
      </div>
      {data.binary ? (
        <EmptyState title="无法预览二进制文件" />
      ) : (
        <>
          {data.truncated ? (
            <p className="text-[12px] text-[var(--warning)]">
              文件过大，仅显示前 512KB
            </p>
          ) : null}
          {renderText(data.path, data.text ?? '')}
        </>
      )}
    </div>
  );
}
