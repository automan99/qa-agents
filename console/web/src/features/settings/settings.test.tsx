import { beforeEach, describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { SettingsPage } from './index';

const SETTINGS = {
  root: '/home/user/atd-repo/.atd',
  productRoot: '/home/user/atd-repo',
  pluginRoot: '/opt/atd-plugin',
  productDirs: {
    cases: 'cases',
    specs: 'specs',
    keywords: 'keywords',
    resources: 'resources',
  },
  rulesRoot: '/opt/atd-plugin/rules',
  rulesOverlay: '/home/user/atd-repo/rules',
  allowedRoots: ['/home/user/atd-repo', '/home/user/atd-cases'],
  nodeBin: '/usr/local/bin/node',
  host: '127.0.0.1',
  port: 5174,
  tokenSet: true,
  authMode: 'token' as const,
  publicUrl: null,
};

const OVERVIEW = {
  productRoot: '/home/user/atd-repo',
  pluginRoot: '/opt/atd-plugin',
  productDirs: {
    cases: 'cases',
    specs: 'specs',
    keywords: 'keywords',
    resources: 'resources',
  },
  branch: 'main',
  lastCommit: {
    sha: 'a137f9c2abcdef0123456789abcdef0123456789',
    shortSha: 'a137f9c2',
    at: '2026-12-05T10:20:00Z',
    subject: 'import cases',
  },
  gitAvailable: true,
  uncommittedCount: 0,
  counts: {
    requirements: 0,
    cases: 0,
    scripts: 0,
    designFiles: 0,
    keywordFiles: 0,
    resourceFiles: 0,
  },
  requirements: [],
  warnings: [],
};

function useSettings(payload: typeof SETTINGS) {
  server.use(http.get('/api/settings', () => HttpResponse.json(payload)));
}

describe('SettingsPage', () => {
  beforeEach(() => {
    window.localStorage.setItem('atd-token', 'super-secret-token');
    server.use(
      http.get('/api/product/overview', () => HttpResponse.json(OVERVIEW)),
    );
  });

  it('shows configuration values and the token status text', async () => {
    useSettings(SETTINGS);

    renderWithProviders(<SettingsPage />);

    expect(
      (await screen.findAllByText('/home/user/atd-repo')).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText('/opt/atd-plugin')).toBeInTheDocument();
    expect(screen.getByText('/home/user/atd-cases')).toBeInTheDocument();
    expect(screen.getByText('/usr/local/bin/node')).toBeInTheDocument();
    expect(screen.getByText('127.0.0.1:5174')).toBeInTheDocument();
    expect(screen.getByText('已配置')).toBeInTheDocument();
    expect(screen.getByText('cases/')).toBeInTheDocument();
    expect(screen.getByText('specs/')).toBeInTheDocument();
    expect(screen.getByText('main')).toBeInTheDocument();
    expect(screen.getByText(/import cases/)).toBeInTheDocument();
  });

  it('shows git unavailable when the overview reports it', async () => {
    useSettings(SETTINGS);
    server.use(
      http.get('/api/product/overview', () =>
        HttpResponse.json({
          ...OVERVIEW,
          branch: null,
          lastCommit: null,
          gitAvailable: false,
        }),
      ),
    );

    renderWithProviders(<SettingsPage />);

    expect((await screen.findAllByText('不可用')).length).toBeGreaterThan(0);
  });

  it('never renders the token value', async () => {
    useSettings(SETTINGS);

    renderWithProviders(<SettingsPage />);

    await screen.findByText('已配置');
    expect(document.body.textContent).not.toContain('super-secret-token');
  });

  it('shows 未配置 when no token is set', async () => {
    useSettings({ ...SETTINGS, tokenSet: false });

    renderWithProviders(<SettingsPage />);

    expect(await screen.findByText('未配置')).toBeInTheDocument();
  });

  it('renders an error state when settings fail to load', async () => {
    server.use(
      http.get('/api/settings', () =>
        HttpResponse.json(
          { error: 'internal_error', message: '设置接口不可用' },
          { status: 500 },
        ),
      ),
    );

    renderWithProviders(<SettingsPage />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('设置接口不可用');
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});
