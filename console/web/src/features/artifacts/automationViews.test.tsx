import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { AutomationDesignView } from './AutomationDesignView';
import { AutomationPlanView } from './AutomationPlanView';
import { CodeManifestView } from './CodeManifestView';

const RUN = '/api/runs/P1/RUN-1';

const HASH_A = `sha256:${'a'.repeat(64)}`;
const HASH_B = `sha256:${'b'.repeat(64)}`;
const HASH_C = `sha256:${'c'.repeat(64)}`;

const DESIGN = {
  artifact_type: 'automation_design_ir',
  capabilities: [
    {
      capability_id: 'AUTO-OPS-aaaaaaaaaaaa',
      legacy_id: 'OPS-1',
      kind: 'OPS',
      name: '创建订单',
      interface_refs: [
        { method: 'POST', path: '/orders', operation_id: 'createOrder' },
      ],
      keyword_ref: 'kw_create_order',
      implementation_status: 'available',
      source_refs: [],
      case_ids: ['TC-1'],
    },
    {
      capability_id: 'AUTO-CHK-bbbbbbbbbbbb',
      legacy_id: 'CHK-1',
      kind: 'CHK',
      name: '订单状态校验',
      interface_refs: [{ method: 'GET', path: '/orders/{id}' }],
      keyword_ref: null,
      implementation_status: 'to_develop',
      source_refs: [],
      case_ids: ['TC-2'],
    },
  ],
  bindings: [
    {
      case_id: 'TC-1',
      section: 'steps',
      step_index: 1,
      capability_ids: ['AUTO-OPS-aaaaaaaaaaaa'],
    },
    {
      case_id: 'TC-2',
      section: 'steps',
      step_index: 1,
      capability_ids: ['AUTO-CHK-bbbbbbbbbbbb'],
    },
  ],
  case_dispositions: [
    { case_id: 'TC-1', disposition: 'auto', reason: '接口可自动化' },
    { case_id: 'TC-2', disposition: 'manual', reason: '需要人工验证' },
  ],
  unresolved: [
    {
      case_id: 'TC-2',
      reason: 'missing_keyword',
      detail: '未找到订单状态关键字',
    },
  ],
};

const PLAN_ITEM_ONE = {
  case_id: 'TC-1',
  code_artifact: 'tests/order/test_tc_1.py',
  target_path: 'tests/order/test_tc_1.py',
  language: 'python',
  framework: 'pytest',
  env_type: 'default',
  testbed: 'staging',
  scenes: ['browser', 'common'],
  keyword_ids: ['kw_create_order'],
  shard_id: 'shard-001',
  automation_disposition: 'auto',
  depends_on: [],
};

const PLAN_ITEM_TWO = {
  case_id: 'TC-2',
  code_artifact: 'tests/order/test_tc_2.py',
  target_path: 'tests/order/test_tc_2.py',
  language: 'python',
  framework: 'pytest',
  env_type: 'default',
  testbed: null,
  scenes: ['common'],
  keyword_ids: [],
  shard_id: 'shard-001',
  automation_disposition: 'auto',
  depends_on: [],
};

const PLAN = {
  artifact_type: 'automation_plan_ir',
  code_root: 'workspace/code',
  target_root: null,
  items: [PLAN_ITEM_ONE, PLAN_ITEM_TWO],
  shards: [
    {
      shard_id: 'shard-001',
      module: 'order',
      env_type: 'default',
      case_ids: ['TC-1', 'TC-2'],
    },
  ],
};

const INCREMENTAL = {
  artifact_type: 'automation_plan_incremental_ir',
  baseline_dir: 'baseline',
  change_set: 'automation-change-set.json',
  code_root: 'workspace/code',
  affected_case_ids: ['TC-1', 'TC-2'],
  items: [PLAN_ITEM_ONE],
  preserved: [
    {
      case_id: 'TC-3',
      code_artifact: 'tests/order/test_tc_3.py',
      content_hash: HASH_A,
    },
  ],
  removed_code: ['tests/order/test_tc_old.py'],
  shards: [
    {
      shard_id: 'shard-001',
      module: 'order',
      env_type: 'default',
      case_ids: ['TC-1', 'TC-2'],
    },
  ],
  summary: {
    affected_cases: 2,
    preserved_cases: 1,
    removed_code: 1,
    affected_code: 1,
  },
};

const MANIFEST = {
  artifact_type: 'code_manifest',
  code_root: 'workspace/code',
  artifacts: [
    {
      path: 'conftest.py',
      kind: 'support_code',
      language: 'python',
      framework: 'pytest',
      content_hash: HASH_A,
      generated_by: { agent_id: 'automation-scaffold', run_id: null },
      source_case_ids: [],
      keyword_ids: [],
      dependencies: [],
      status: 'scaffolded',
    },
    {
      path: 'tests/order/test_tc_1.py',
      language: 'python',
      framework: 'pytest',
      content_hash: HASH_B,
      generated_by: { agent_id: 'automation-scaffold', run_id: null },
      source_case_ids: ['TC-1'],
      keyword_ids: ['kw_create_order'],
      dependencies: [],
      status: 'generated',
    },
    {
      path: 'tests/checkout/test_tc_2.py',
      language: 'python',
      framework: 'pytest',
      content_hash: HASH_C,
      generated_by: { agent_id: 'automation-scaffold', run_id: null },
      source_case_ids: ['TC-2'],
      keyword_ids: ['kw_pay'],
      dependencies: [],
      status: 'verified',
    },
  ],
};

function artifactHandler(file: string, data: unknown) {
  return http.get(`${RUN}/artifacts/${file}`, () =>
    HttpResponse.json({
      key: file,
      artifactType: (data as Record<string, unknown>).artifact_type,
      data,
    }),
  );
}

function notFoundHandler(file: string) {
  return http.get(`${RUN}/artifacts/${file}`, () =>
    HttpResponse.json(
      { error: 'artifact_not_found', message: `artifact not found: ${file}` },
      { status: 404 },
    ),
  );
}

describe('AutomationDesignView', () => {
  it('renders capabilities, bindings, dispositions, and the unresolved warning', async () => {
    server.use(artifactHandler('automation-design-ir.json', DESIGN));

    renderWithProviders(
      <AutomationDesignView projectId="P1" runId="RUN-1" />,
    );

    expect(await screen.findByText('创建订单')).toBeInTheDocument();
    expect(screen.getByText('订单状态校验')).toBeInTheDocument();

    // Capability columns: kind, implementation status, legacy id, refs, keyword.
    expect(screen.getByText('OPS-1')).toBeInTheDocument();
    expect(screen.getByText('CHK-1')).toBeInTheDocument();
    expect(screen.getByText('createOrder')).toBeInTheDocument();
    expect(screen.getByText('GET /orders/{id}')).toBeInTheDocument();
    expect(screen.getByText('kw_create_order')).toBeInTheDocument();
    expect(screen.getByText('available')).toBeInTheDocument();
    expect(screen.getByText('to_develop')).toBeInTheDocument();
    expect(
      screen.getAllByText('AUTO-OPS-aaaaaaaaaaaa').length,
    ).toBeGreaterThan(0);

    // Bindings render case → section/step → capability.
    expect(screen.getAllByText('steps #1')).toHaveLength(2);

    // Dispositions use distinct tones but keep the raw disposition text.
    expect(screen.getByText('auto')).toBeInTheDocument();
    expect(screen.getByText('manual')).toBeInTheDocument();
    expect(screen.getByText('接口可自动化')).toBeInTheDocument();
    expect(screen.getByText('需要人工验证')).toBeInTheDocument();

    // Unresolved items trigger the warning banner and table.
    expect(screen.getByText('存在未解决项')).toBeInTheDocument();
    expect(screen.getByText('missing_keyword')).toBeInTheDocument();
    expect(
      screen.getByText('未找到订单状态关键字'),
    ).toBeInTheDocument();
  });
});

describe('AutomationPlanView', () => {
  it('renders plan items and shards for automation_plan_ir', async () => {
    server.use(artifactHandler('automation-plan-ir.json', PLAN));

    renderWithProviders(
      <AutomationPlanView projectId="P1" runId="RUN-1" />,
    );

    expect(await screen.findByText('workspace/code')).toBeInTheDocument();
    expect(screen.getByText('计划项（2）')).toBeInTheDocument();
    expect(screen.getByText('分片（1）')).toBeInTheDocument();

    const itemRow = screen
      .getByText('tests/order/test_tc_1.py')
      .closest('tr');
    expect(itemRow).not.toBeNull();
    const item = within(itemRow as HTMLElement);
    expect(item.getByText('TC-1')).toBeInTheDocument();
    expect(item.getByText('browser')).toBeInTheDocument();
    expect(item.getByText('common')).toBeInTheDocument();
    expect(item.getByText('staging')).toBeInTheDocument();
    expect(item.getByText('shard-001')).toBeInTheDocument();
    expect(item.getByText('kw_create_order')).toBeInTheDocument();

    const shardRow = screen.getByText('order').closest('tr');
    expect(shardRow).not.toBeNull();
    const shard = within(shardRow as HTMLElement);
    expect(shard.getByText('shard-001')).toBeInTheDocument();
    expect(shard.getByText('TC-1')).toBeInTheDocument();
    expect(shard.getByText('TC-2')).toBeInTheDocument();
  });

  it('renders incremental affected, preserved, and removed data', async () => {
    server.use(
      notFoundHandler('automation-plan-ir.json'),
      artifactHandler('automation-plan-incremental-ir.json', INCREMENTAL),
    );

    renderWithProviders(
      <AutomationPlanView projectId="P1" runId="RUN-1" />,
    );

    expect(
      await screen.findByText('tests/order/test_tc_1.py'),
    ).toBeInTheDocument();
    expect(screen.getByText('TC-2')).toBeInTheDocument();
    expect(screen.getByText('受影响计划项（1）')).toBeInTheDocument();

    // Preserved table.
    expect(screen.getByText('保留代码（1）')).toBeInTheDocument();
    expect(screen.getByText('TC-3')).toBeInTheDocument();
    expect(
      screen.getByText('tests/order/test_tc_3.py'),
    ).toBeInTheDocument();
    expect(screen.getByText(HASH_A)).toBeInTheDocument();

    // Removed code list.
    expect(screen.getByText('移除代码（1）')).toBeInTheDocument();
    expect(
      screen.getByText('tests/order/test_tc_old.py'),
    ).toBeInTheDocument();

    const preservedTile = screen.getByText('保留用例').closest('div');
    expect(preservedTile).not.toBeNull();
    expect(
      within(preservedTile as HTMLElement).getByText('1'),
    ).toBeInTheDocument();

    const affectedTile = screen.getByText('受影响用例').closest('div');
    expect(affectedTile).not.toBeNull();
    expect(
      within(affectedTile as HTMLElement).getByText('2'),
    ).toBeInTheDocument();

    const removedTile = screen.getByText('移除代码').closest('div');
    expect(removedTile).not.toBeNull();
    expect(
      within(removedTile as HTMLElement).getByText('1'),
    ).toBeInTheDocument();
  });
});

describe('CodeManifestView', () => {
  it('renders paths, hashes, statuses, and counts by kind', async () => {
    server.use(artifactHandler('code-manifest.json', MANIFEST));

    renderWithProviders(<CodeManifestView projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('conftest.py')).toBeInTheDocument();
    expect(screen.getByText('产物总数')).toBeInTheDocument();

    const scaffoldRow = screen.getByText('conftest.py').closest('tr');
    expect(scaffoldRow).not.toBeNull();
    const scaffold = within(scaffoldRow as HTMLElement);
    expect(scaffold.getByText('support_code')).toBeInTheDocument();
    expect(scaffold.getByText('scaffolded')).toBeInTheDocument();
    expect(scaffold.getByText(HASH_A)).toBeInTheDocument();
    expect(scaffold.getByText('python / pytest')).toBeInTheDocument();

    const generatedRow = screen
      .getByText('tests/order/test_tc_1.py')
      .closest('tr');
    expect(generatedRow).not.toBeNull();
    const generated = within(generatedRow as HTMLElement);
    expect(generated.getByText('test_code')).toBeInTheDocument();
    expect(generated.getByText('generated')).toBeInTheDocument();
    expect(generated.getByText(HASH_B)).toBeInTheDocument();
    expect(generated.getByText('TC-1')).toBeInTheDocument();
    expect(
      generated.getByText('kw_create_order'),
    ).toBeInTheDocument();

    const verifiedRow = screen
      .getByText('tests/checkout/test_tc_2.py')
      .closest('tr');
    expect(verifiedRow).not.toBeNull();
    expect(
      within(verifiedRow as HTMLElement).getByText('verified'),
    ).toBeInTheDocument();
    expect(
      within(verifiedRow as HTMLElement).getByText(HASH_C),
    ).toBeInTheDocument();

    const defaultKindTile = screen
      .getByText('类型 · test_code')
      .closest('div');
    expect(defaultKindTile).not.toBeNull();
    expect(
      within(defaultKindTile as HTMLElement).getByText('2'),
    ).toBeInTheDocument();

    const supportKindTile = screen
      .getByText('类型 · support_code')
      .closest('div');
    expect(supportKindTile).not.toBeNull();
    expect(
      within(supportKindTile as HTMLElement).getByText('1'),
    ).toBeInTheDocument();

    const verifiedStatusTile = screen
      .getByText('状态 · verified')
      .closest('div');
    expect(verifiedStatusTile).not.toBeNull();
    expect(
      within(verifiedStatusTile as HTMLElement).getByText('1'),
    ).toBeInTheDocument();
  });
});

describe('automation artifact views missing artifacts', () => {
  it('renders an empty state instead of crashing when artifacts are missing', async () => {
    server.use(
      notFoundHandler('automation-design-ir.json'),
      notFoundHandler('automation-plan-ir.json'),
      notFoundHandler('automation-plan-incremental-ir.json'),
      notFoundHandler('code-manifest.json'),
    );

    renderWithProviders(
      <>
        <AutomationDesignView projectId="P1" runId="RUN-1" />
        <AutomationPlanView projectId="P1" runId="RUN-1" />
        <CodeManifestView projectId="P1" runId="RUN-1" />
      </>,
    );

    expect(
      await screen.findByText('该运行还没有自动化设计'),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('该运行还没有自动化计划'),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('该运行还没有代码清单'),
    ).toBeInTheDocument();
  });

  it('renders no mutation controls', async () => {
    server.use(
      artifactHandler('automation-design-ir.json', DESIGN),
      artifactHandler('automation-plan-ir.json', PLAN),
      artifactHandler('code-manifest.json', MANIFEST),
    );

    renderWithProviders(
      <>
        <AutomationDesignView projectId="P1" runId="RUN-1" />
        <AutomationPlanView projectId="P1" runId="RUN-1" />
        <CodeManifestView projectId="P1" runId="RUN-1" />
      </>,
    );

    await screen.findByText('创建订单');
    await screen.findByText('staging');
    await screen.findByText('conftest.py');

    expect(screen.queryByRole('button')).toBeNull();
  });
});
