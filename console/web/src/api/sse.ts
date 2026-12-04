import { getToken } from './client';
import type { RunEvent } from './types';

export function openEventStream(
  projectId: string,
  runId: string,
  onEvent: (event: RunEvent) => void,
): EventSource {
  const params = new URLSearchParams({ projectId, runId, token: getToken() });
  const source = new EventSource(`/api/events?${params.toString()}`);
  source.onmessage = (message: MessageEvent<string>) => {
    try {
      onEvent(JSON.parse(message.data) as RunEvent);
    } catch {
      // Ignore malformed payloads; EventSource reconnects on its own.
    }
  };
  return source;
}
