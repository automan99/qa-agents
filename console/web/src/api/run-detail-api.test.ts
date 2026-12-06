import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../test/msw';
import { getRunGates, getRunOverview } from './endpoints';

describe('run detail API', () => {
  it('loads gate details', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/gates', () =>
        HttpResponse.json({
          items: [
            {
              id: 'G3',
              status: 'fail',
              checked_at: null,
              blockers: ['b'],
              warnings: [],
            },
          ],
          coverage: null,
          warnings: [],
        }),
      ),
    );
    const data = await getRunGates('P1', 'RUN-1');
    expect(data.items[0].id).toBe('G3');
  });

  it('loads the run overview', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/overview', () =>
        HttpResponse.json({
          execution: null,
          testPoints: null,
          testCaseCount: null,
          automationFileCount: null,
          requirement: { path: '交易/退款', name: '退款' },
          warnings: [],
        }),
      ),
    );
    const data = await getRunOverview('P1', 'RUN-1');
    expect(data.requirement?.path).toBe('交易/退款');
  });
});
