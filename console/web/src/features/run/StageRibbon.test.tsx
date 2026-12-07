import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { CapabilitiesView, RunStatus } from '../../api/types';
import { StageRibbon } from './StageRibbon';

type Pipeline = CapabilitiesView['pipelines'][number];

const PIPELINE: Pipeline = {
  id: 'first-design',
  description: '',
  phases: [
    { id: 'A1', name: 'requirement-analysis', agent: 'a', dependsOn: [], gates: ['G1'] },
    { id: 'A2', name: 'experience-retrieval', agent: 'a', dependsOn: ['A1'], gates: [] },
    { id: 'A3', name: 'test-strategy', agent: 'a', dependsOn: ['A1', 'A2'], gates: ['G2'] },
    { id: 'A4', name: 'test-modeling', agent: 'a', dependsOn: ['A3'], gates: [] },
    { id: 'A4.5', name: 'coverage-obligation-generation', agent: 'tool-plane', dependsOn: ['A4'], gates: [] },
    { id: 'A5', name: 'test-point-design', agent: 'a', dependsOn: ['A4.5', 'A2'], gates: ['G3'] },
    { id: 'A6', name: 'module-case-design', agent: 'a', dependsOn: ['A5'], gates: [] },
    { id: 'A7', name: 'risk-exploration', agent: 'a', dependsOn: ['A5'], gates: [] },
    { id: 'A5.5', name: 'coverage-reconciliation', agent: 'tool-plane', dependsOn: ['A5', 'A7'], gates: [] },
    { id: 'A7.5', name: 'coverage-risk-merge', agent: 'tool-plane', dependsOn: ['A7', 'A5.5'], gates: [] },
    { id: 'A8', name: 'independent-review', agent: 'a', dependsOn: ['A6', 'A7.5'], gates: ['G4'] },
    { id: 'A9', name: 'document-assembly', agent: 'a', dependsOn: ['A8'], gates: ['G5'] },
  ],
};

const STATUS: RunStatus = {
  run_id: 'RUN-1',
  project_id: 'P1',
  dag: 'first-design',
  state: 'running',
  current_phase: 'A5.5',
  active_phases: ['A5.5'],
  phases: {
    A1: { status: 'passed' },
    A2: { status: 'passed' },
    A3: { status: 'passed' },
    A4: { status: 'passed' },
    'A4.5': { status: 'passed' },
    A5: { status: 'passed' },
    A6: { status: 'passed' },
    A7: { status: 'passed' },
    'A5.5': { status: 'running' },
    'A7.5': { status: 'pending' },
    A8: { status: 'pending' },
    A9: { status: 'pending' },
  },
  gates: { G1: 'pass', G2: 'pass', G3: 'pass', G4: 'pending', G5: 'pending' },
  progress: { total_modules: 0, finished_modules: 0, running_modules: [] },
  pending_decisions: [],
  decisions: [],
  last_event_at: '2026-12-07T08:00:00Z',
};

describe('StageRibbon', () => {
  it('hides decimal tool phases from the stage ribbon', () => {
    render(<StageRibbon status={STATUS} pipeline={PIPELINE} />);

    for (const id of ['A4.5', 'A5.5', 'A7.5']) {
      expect(screen.queryByText(new RegExp(id.replace('.', '\\.')))).not.toBeInTheDocument();
    }
    for (const name of ['覆盖义务生成', '覆盖义务调和', '覆盖风险合并']) {
      expect(screen.queryByText(name)).not.toBeInTheDocument();
    }

    expect(screen.getByText('A1 需求分析')).toBeInTheDocument();
    expect(screen.getByText('A8 独立评审')).toBeInTheDocument();
  });

  it('marks the parallel A6 and A7 phases', () => {
    render(<StageRibbon status={STATUS} pipeline={PIPELINE} />);

    const a6 = screen.getByText('A6 模块用例设计').closest('[role="listitem"]');
    const a7 = screen.getByText('A7 风险探索').closest('[role="listitem"]');
    const a5 = screen.getByText('A5 测试点设计').closest('[role="listitem"]');

    expect(a6).not.toBeNull();
    expect(a7).not.toBeNull();
    expect(within(a6 as HTMLElement).getByText('并行')).toBeInTheDocument();
    expect(within(a7 as HTMLElement).getByText('并行')).toBeInTheDocument();
    expect(within(a5 as HTMLElement).queryByText('并行')).not.toBeInTheDocument();
  });
});
