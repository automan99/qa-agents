import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

export const server = setupServer(
  http.get('/api/capabilities', () =>
    HttpResponse.json({
      pipelines: [],
      skills: [],
      methods: [],
      agents: [],
      rulesSummary: { total: 0, byScope: {}, byType: {} },
    }),
  ),
  http.get('/api/runs', () => HttpResponse.json({ items: [] })),
  http.get('/api/runs/:projectId/:runId/tree', () =>
    HttpResponse.json({ kind: 'tree', type: 'test_points', roots: [] }),
  ),
  http.get('/api/runs/:projectId/:runId/overview', () =>
    HttpResponse.json({
      execution: null,
      testPoints: null,
      testCaseCount: null,
      automationFileCount: null,
      requirement: null,
      warnings: [],
    }),
  ),
  http.get('/api/runs/:projectId/:runId/gates', () =>
    HttpResponse.json({ items: [], coverage: null, warnings: [] }),
  ),
  http.get('/api/rules', () => HttpResponse.json({ items: [] })),
  http.get('/api/auth/me', () =>
    HttpResponse.json({
      authenticated: true,
      authMode: 'token',
      user: null,
    }),
  ),
  http.get('/api/workspaces', () =>
    HttpResponse.json({
      items: [
        {
          id: '/workspace',
          name: 'workspace',
          productRoot: '/workspace',
          addedAt: '2026-01-01T00:00:00.000Z',
          active: true,
        },
      ],
      activeId: '/workspace',
    }),
  ),
);
