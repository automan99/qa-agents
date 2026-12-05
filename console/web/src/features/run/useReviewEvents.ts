import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { openEventStream } from '../../api/sse';

/**
 * Refresh the run and review queries whenever the tool plane emits a
 * `review_*` event. Mirrors `useDecisionEvents` so both panels stay live
 * when the review is opened, marked, submitted, or reopened elsewhere.
 */
export function useReviewEvents(projectId: string, runId: string): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!projectId || !runId) {
      return undefined;
    }
    let source: EventSource | null = null;
    try {
      source = openEventStream(projectId, runId, (event) => {
        if (
          typeof event.event === 'string' &&
          event.event.startsWith('review_')
        ) {
          void queryClient.invalidateQueries({
            queryKey: ['run', projectId, runId],
          });
          void queryClient.invalidateQueries({
            queryKey: ['reviews', projectId, runId],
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
