import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../test/msw';
import { getWorkbench } from './endpoints';

describe('workbench API', () => {
  it('loads the workbench view', async () => {
    server.use(
      http.get('/api/workbench', () =>
        HttpResponse.json({
          inbox: [
            {
              id: 'gate:P1/RUN-1',
              kind: 'gate',
              projectId: 'P1',
              runId: 'RUN-1',
              dag: 'first-design',
              phase: 'A5',
              count: 1,
              reason: 'G3 未通过',
              href: '/runs/P1/RUN-1/stage',
              tone: 'danger',
              updatedAt: '2026-12-05T10:00:00Z',
            },
          ],
          running: [],
          completed: [],
          health: { items: [], warnings: [] },
          counts: { pending: 1, running: 0, completed: 0, uncommitted: 0 },
          generatedAt: '2026-12-06T00:00:00Z',
          warnings: [],
        }),
      ),
    );
    const data = await getWorkbench();
    expect(data.counts.pending).toBe(1);
    expect(data.inbox[0].kind).toBe('gate');
  });
});
