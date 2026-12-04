import { useEffect, useState } from 'react';
import type { RunEvent } from '../../api/types';
import { openEventStream } from '../../api/sse';

const MAX_EVENTS = 200;

/** Stable identity for an event, per the Plan 3 dedupe rule. */
export function eventKey(event: RunEvent): string {
  return [
    event.timestamp ?? '',
    event.event ?? '',
    event.phase ?? '',
    event.module ?? '',
    event.message ?? '',
  ].join('\u0000');
}

export function useRunEvents(projectId: string, runId: string): RunEvent[] {
  const [events, setEvents] = useState<RunEvent[]>([]);

  useEffect(() => {
    setEvents([]);
    if (!projectId || !runId) {
      return undefined;
    }

    let source: EventSource | null = null;
    try {
      source = openEventStream(projectId, runId, (event) => {
        if (!event || typeof event !== 'object') {
          return;
        }
        setEvents((previous) => {
          const key = eventKey(event);
          if (previous.some((existing) => eventKey(existing) === key)) {
            return previous;
          }
          return [event, ...previous].slice(0, MAX_EVENTS);
        });
      });
    } catch {
      // EventSource may be unavailable (SSR/jsdom) or blocked; static logs remain.
      return undefined;
    }

    return () => {
      source?.close();
    };
  }, [projectId, runId]);

  return events;
}
