import { EmptyState } from '../../ui/EmptyState';

export interface ArtifactsPanelProps {
  projectId: string;
  runId: string;
  initialType?: string;
}

export function ArtifactsPanel(_props: ArtifactsPanelProps) {
  return <EmptyState title="产物视图尚未接入" />;
}
