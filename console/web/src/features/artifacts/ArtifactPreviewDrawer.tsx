import type { ArtifactEntry } from '../../api/types';
import { Drawer } from '../../ui/Drawer';
import { EmptyState } from '../../ui/EmptyState';
import { findArtifactKind } from './artifactKinds';
import { ArtifactPreview } from './ArtifactsPanel';
import { RawJsonToggle } from './RawJsonToggle';

export interface ArtifactPreviewDrawerProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  runId: string;
  entry: ArtifactEntry | null;
}

export function ArtifactPreviewDrawer({
  open,
  onClose,
  projectId,
  runId,
  entry,
}: ArtifactPreviewDrawerProps) {
  const kind = entry ? findArtifactKind(entry.artifactType) : undefined;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={<span className="break-all font-mono text-xs">{entry?.key ?? '产物预览'}</span>}
    >
      {entry ? (
        kind ? (
          <ArtifactPreview
            projectId={projectId}
            runId={runId}
            kind={kind.kind}
            artifactKey={entry.key}
          />
        ) : (
          <RawJsonToggle
            projectId={projectId}
            runId={runId}
            artifactKey={entry.key}
          >
            <EmptyState
              title="暂不支持人话视图"
              description="该产物类型暂无专用渲染器，请切换到 JSON 查看原始产物。"
            />
          </RawJsonToggle>
        )
      ) : null}
    </Drawer>
  );
}
