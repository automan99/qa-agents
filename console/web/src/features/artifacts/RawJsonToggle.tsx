import { useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getArtifact } from '../../api/endpoints';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { Tabs } from '../../ui/Tabs';
import { apiErrorMessage } from './format';

type JsonMode = 'read' | 'json';

export interface RawJsonToggleProps {
  projectId: string;
  runId: string;
  /** Artifact key from the artifact list; absent means no raw file exists. */
  artifactKey?: string;
  children: ReactNode;
}

function RawJsonView({
  projectId,
  runId,
  artifactKey,
}: {
  projectId: string;
  runId: string;
  artifactKey?: string;
}) {
  const query = useQuery({
    queryKey: ['artifact-raw', projectId, runId, artifactKey],
    enabled: Boolean(artifactKey),
    queryFn: () =>
      getArtifact<unknown>(projectId, runId, artifactKey as string),
  });

  if (!artifactKey) {
    return <ErrorState message="未找到该类型的原始产物文件" />;
  }
  if (query.isPending) {
    return <Spinner label="加载原始产物" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '原始产物加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  let text: string;
  try {
    text = JSON.stringify(query.data?.data, null, 2) ?? 'null';
  } catch {
    text = String(query.data?.data);
  }

  return (
    <div className="space-y-2">
      <p className="font-mono text-xs text-[var(--text-muted)]">
        路径：{query.data?.key ?? artifactKey}
      </p>
      <pre
        aria-label="原始 JSON"
        className="max-h-[70vh] overflow-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] p-3 text-xs leading-relaxed"
      >
        {text}
      </pre>
    </div>
  );
}

/**
 * Reading / raw-JSON switch for an artifact. JSON mode always calls the raw
 * artifact endpoint (`getArtifact`) rather than serializing a view model.
 */
export function RawJsonToggle({
  projectId,
  runId,
  artifactKey,
  children,
}: RawJsonToggleProps) {
  const [mode, setMode] = useState<JsonMode>('read');

  return (
    <div className="min-w-0">
      <div className="mb-3 flex justify-end">
        <Tabs
          tabs={[
            { id: 'read', label: '阅读' },
            { id: 'json', label: 'JSON' },
          ]}
          value={mode}
          onChange={(id) => setMode(id === 'json' ? 'json' : 'read')}
        />
      </div>
      {mode === 'read' ? (
        <div className="min-w-0">{children}</div>
      ) : (
        <RawJsonView
          projectId={projectId}
          runId={runId}
          artifactKey={artifactKey}
        />
      )}
    </div>
  );
}
