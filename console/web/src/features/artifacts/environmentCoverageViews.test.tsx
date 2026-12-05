import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { AutomationCoverageView } from './AutomationCoverageView';
import { EnvironmentProfileView } from './EnvironmentProfileView';

const RUN = '/api/runs/P1/RUN-1';
const ENV_FILE = 'environment-profile-ir.json';
const COVERAGE_FILE = 'automation-coverage-ir.json';

const ENV_FINGERPRINT = `sha256:${'a'.repeat(64)}`;

function artifactHandler(file: string, data: unknown) {
  return http.get(`${RUN}/artifacts/${file}`, () =>
    HttpResponse.json({
      key: file,
      artifactType: (data as Record<string, unknown>).artifact_type,
      data,
    }),
  );
}

function missingHandler(file: string) {
  return http.get(`${RUN}/artifacts/${file}`, () =>
    HttpResponse.json(
      { error: 'artifact_not_found', message: `artifact not found: ${file}` },
      { status: 404 },
    ),
  );
}

const ENV_PROFILE = {
  artifact_type: 'environment_profile_ir',
  env_fingerprint: ENV_FINGERPRINT,
  env_types: ['local', 'container'],
  default_env_type: 'local',
  testbeds: [
    {
      name: 'primary-db',
      env_type: 'local',
      variables: {
        DB_HOST: '127.0.0.1',
        DB_PASSWORD: 'super-secret-value',
      },
      secret_refs: ['db_password'],
      capabilities: ['common', 'browser'],
    },
  ],
  executors: [
    {
      name: 'playwright-local',
      http_base_url: 'http://127.0.0.1:4444',
      token_ref: 'executor_token',
      headless: true,
    },
  ],
  mcp_endpoints: ['http://127.0.0.1:7000/mcp'],
  redaction: { mode: 'secrets' },
};

const COVERAGE = {
  artifact_type: 'automation_coverage_ir',
  obligations: [
    {
      obligation_id: 'O-1',
      risk_level: 'CRITICAL',
      designed: true,
      automated: true,
      verified: true,
      case_ids: ['TC-1'],
      code_artifacts: ['tests/test_a.py'],
      execution_evidence: ['reports/junit.xml'],
      disposition: 'covered',
    },
    {
      obligation_id: 'O-2',
      risk_level: 'HIGH',
      designed: true,
      automated: true,
      verified: false,
      case_ids: ['TC-2'],
      code_artifacts: ['tests/test_b.py'],
      execution_evidence: [],
      disposition: 'pending',
    },
    {
      obligation_id: 'O-3',
      risk_level: 'HIGH',
      designed: false,
      automated: false,
      verified: false,
      case_ids: [],
      code_artifacts: [],
      execution_evidence: [],
      disposition: 'not_applicable',
    },
    {
      obligation_id: 'O-4',
      risk_level: 'LOW',
      designed: true,
      automated: false,
      verified: false,
      case_ids: ['TC-4'],
      code_artifacts: [],
      execution_evidence: [],
      disposition: 'waived',
    },
  ],
  summary: {
    total: 4,
    designed: 0.75,
    automated: 0.5,
    verified: 0.25,
    by_risk: {
      CRITICAL: { total: 1, verified: 1 },
      HIGH: { total: 2, verified: 0 },
      MEDIUM: { total: 0, verified: 0 },
      LOW: { total: 1, verified: 0 },
    },
  },
};

describe('EnvironmentProfileView', () => {
  it('renders profile details and secret references without secret values', async () => {
    server.use(artifactHandler(ENV_FILE, ENV_PROFILE));

    renderWithProviders(<EnvironmentProfileView projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText(ENV_FINGERPRINT)).toBeInTheDocument();
    expect(screen.getByText('container')).toBeInTheDocument();
    expect(screen.getByText('默认环境类型')).toBeInTheDocument();
    expect(screen.getByText('secrets')).toBeInTheDocument();

    expect(screen.getByText('db_password')).toBeInTheDocument();
    expect(screen.getByText('DB_PASSWORD')).toBeInTheDocument();
    expect(screen.getByText('executor_token')).toBeInTheDocument();
    expect(screen.getByText('http://127.0.0.1:4444')).toBeInTheDocument();
    expect(screen.getByText('http://127.0.0.1:7000/mcp')).toBeInTheDocument();

    expect(screen.getByText('凭据只以引用形式展示')).toBeInTheDocument();

    expect(screen.queryByText('super-secret-value')).toBeNull();
    expect(document.body.textContent).not.toContain('super-secret-value');
  });

  it('shows an empty state when the environment profile artifact is missing', async () => {
    server.use(missingHandler(ENV_FILE));

    renderWithProviders(<EnvironmentProfileView projectId="P1" runId="RUN-1" />);

    expect(
      await screen.findByText('该运行还没有环境 profile'),
    ).toBeInTheDocument();
  });
});

describe('AutomationCoverageView', () => {
  it('renders summary percentages, risk buckets, obligations, and warnings', async () => {
    server.use(artifactHandler(COVERAGE_FILE, COVERAGE));

    renderWithProviders(<AutomationCoverageView projectId="P1" runId="RUN-1" />);

    expect(await screen.findByText('75%')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByText('25%')).toBeInTheDocument();

    const riskTable = screen.getByRole('table', { name: '按风险分布' });
    const highRiskRow = riskTable.querySelector('tr[data-risk="HIGH"]');
    expect(highRiskRow).not.toBeNull();
    expect(
      within(highRiskRow as HTMLElement).getByText('2'),
    ).toBeInTheDocument();
    expect(
      within(highRiskRow as HTMLElement).getByText('0'),
    ).toBeInTheDocument();

    const obligationTable = screen.getByRole('table', { name: '覆盖义务' });
    const covered = obligationTable.querySelector(
      'tr[data-obligation-id="O-1"]',
    ) as HTMLElement;
    expect(covered).not.toBeNull();
    expect(within(covered).getByText('covered')).toBeInTheDocument();
    expect(within(covered).getByText('TC-1')).toBeInTheDocument();
    expect(within(covered).getByText('tests/test_a.py')).toBeInTheDocument();
    expect(within(covered).getByText('reports/junit.xml')).toBeInTheDocument();

    const unverifiedHigh = obligationTable.querySelector(
      'tr[data-obligation-id="O-2"]',
    ) as HTMLElement;
    expect(unverifiedHigh).toHaveAttribute(
      'data-high-risk-unverified',
      'true',
    );
    expect(unverifiedHigh).toHaveTextContent('pending');

    const notApplicableHigh = obligationTable.querySelector(
      'tr[data-obligation-id="O-3"]',
    ) as HTMLElement;
    expect(notApplicableHigh).not.toHaveAttribute(
      'data-high-risk-unverified',
    );

    const waivedLow = obligationTable.querySelector(
      'tr[data-obligation-id="O-4"]',
    ) as HTMLElement;
    expect(waivedLow).not.toHaveAttribute('data-high-risk-unverified');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('高风险义务未验证');
    expect(alert).toHaveTextContent('O-2');
    expect(alert).not.toHaveTextContent('O-3');
    expect(alert).not.toHaveTextContent('O-4');
  });

  it('shows an empty state when the coverage artifact is missing', async () => {
    server.use(missingHandler(COVERAGE_FILE));

    renderWithProviders(<AutomationCoverageView projectId="P1" runId="RUN-1" />);

    expect(
      await screen.findByText('该运行还没有三层覆盖台账'),
    ).toBeInTheDocument();
  });
});

describe('read-only console views', () => {
  it('renders no mutation controls', async () => {
    server.use(artifactHandler(ENV_FILE, ENV_PROFILE));
    const environment = renderWithProviders(
      <EnvironmentProfileView projectId="P1" runId="RUN-1" />,
    );
    await screen.findByText(ENV_FINGERPRINT);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
    environment.unmount();

    server.use(artifactHandler(COVERAGE_FILE, COVERAGE));
    renderWithProviders(<AutomationCoverageView projectId="P1" runId="RUN-1" />);
    await screen.findByText('75%');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
  });
});
