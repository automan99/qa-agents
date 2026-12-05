import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { openEventStream } from '../../api/sse';

export function useDecisionEvents(projectId: string, runId: string): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!projectId || !runId) {
      return undefined;
    }
    let source: EventSource | null = null;
    try {
      source = openEventStream(projectId, runId, (event) => {
        if (
          event.event === 'decision_required' ||
          event.event === 'decision_resolved'
        ) {
          void queryClient.invalidateQueries({
            queryKey: ['run', projectId, runId],
          });
        }
      });
    } catch {
      return undefined;
    }
    return () => {
      source?.close();
    };
  }, [projectId, runId, queryClient]);
}
