import { beforeEach, describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import { SettingsPage } from './index';

const SETTINGS = {
  root: '/home/user/atd-repo',
  allowedRoots: ['/home/user/atd-repo', '/home/user/atd-cases'],
  nodeBin: '/usr/local/bin/node',
  host: '127.0.0.1',
  port: 5174,
  tokenSet: true,
};

function useSettings(payload: typeof SETTINGS) {
  server.use(http.get('/api/settings', () => HttpResponse.json(payload)));
}

describe('SettingsPage', () => {
  beforeEach(() => {
    window.localStorage.setItem('atd-token', 'super-secret-token');
  });

  it('shows configuration values and the token status text', async () => {
    useSettings(SETTINGS);

    renderWithProviders(<SettingsPage />);

    expect(
      (await screen.findAllByText('/home/user/atd-repo')).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText('/home/user/atd-cases')).toBeInTheDocument();
    expect(screen.getByText('/usr/local/bin/node')).toBeInTheDocument();
    expect(screen.getByText('127.0.0.1:5174')).toBeInTheDocument();
    expect(screen.getByText('已配置')).toBeInTheDocument();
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
