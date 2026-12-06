import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { RunOverviewView } from '../../api/types';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { RunArtifactsView } from './RunArtifactsView';

const OVERVIEW: RunOverviewView = {
  execution: null,
  testPoints: { total: 2, covered: 1, notApplicable: 0, uncovered: 1 },
  testCaseCount: 1,
  automationFileCount: 2,
  requirement: null,
  warnings: [],
};

describe('RunArtifactsView', () => {
  it('shows artifact counts, toggles test points/cases, and file cards', async () => {
    server.use(
      http.get('/api/runs/P1/RUN-1/artifacts', () =>
        HttpResponse.json({
          items: [
            {
              key: 'test-point-ir.json',
              file: 'test-point-ir.json',
              artifactType: 'test_point_ir',
              size: 2048,
              modifiedAt: '2026-12-06T01:00:00Z',
            },
            {
              key: 'cases/module-01.json',
              file: 'cases/module-01.json',
              artifactType: 'test_case_ir',
              size: 4096,
              modifiedAt: '2026-12-06T02:00:00Z',
            },
          ],
        }),
      ),
      http.get('/api/runs/P1/RUN-1/views/test-points', () =>
        HttpResponse.json({
          kind: 'test_points',
          items: [
            {
              id: 'TP-1',
              title: '测试点一',
              module: 'M',
              category: '',
              status: 'covered',
              requirementIds: [],
              ruleIds: [],
              designMethods: [],
              coverageDimensions: [],
              interfaceRefs: [],
              sourceRefs: [],
            },
          ],
        }),
      ),
      http.get('/api/runs/P1/RUN-1/views/test-cases', () =>
        HttpResponse.json({
          kind: 'test_cases',
          items: [
            {
              caseId: 'TC-1',
              title: '用例一',
              module: 'M',
              priority: 'P0',
              testType: '',
              designMethod: '',
              preconditions: [],
              testData: [],
              steps: [],
              expectedResults: [],
              coverageDimensions: [],
              interfaceRefs: [],
              requirementIds: [],
              testPointIds: [],
              version: 1,
              changeStatus: '',
              status: '',
            },
          ],
        }),
      ),
      http.get('/api/runs/P1/RUN-1/tree', () =>
        HttpResponse.json({ kind: 'tree', type: 'test_points', roots: [] }),
      ),
    );
    renderWithProviders(
      <RunArtifactsView projectId="P1" runId="RUN-1" overview={OVERVIEW} />,
    );
    expect(await screen.findByText('运行产物')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '测试点 2' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '用例 1' })).toBeInTheDocument();
    expect(screen.getByText('test-point-ir.json')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '用例 1' }));
    expect(await screen.findByText('用例一')).toBeInTheDocument();
  });
});
