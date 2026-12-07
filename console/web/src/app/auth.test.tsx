import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test/msw';
import { renderWithProviders } from '../test/render';
import { AuthGate } from './AuthGate';

describe('AuthGate', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('redirects unauthenticated oauth users to TP login', async () => {
    server.use(
      http.get('/api/auth/me', () =>
        HttpResponse.json({
          authenticated: false,
          authMode: 'oauth',
          user: null,
        }),
      ),
    );
    const assign = vi.fn();
    vi.stubGlobal('location', {
      assign,
      href: 'http://localhost/',
      pathname: '/runs',
      search: '',
      origin: 'http://localhost',
    });
    renderWithProviders(
      <AuthGate>
        <div>content</div>
      </AuthGate>,
    );
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(
        '/api/auth/login?return_to=%2Fruns',
      ),
    );
  });

  it('renders children in token mode', async () => {
    server.use(
      http.get('/api/auth/me', () =>
        HttpResponse.json({
          authenticated: true,
          authMode: 'token',
          user: null,
        }),
      ),
    );
    renderWithProviders(
      <AuthGate>
        <div>content</div>
      </AuthGate>,
    );
    expect(await screen.findByText('content')).toBeInTheDocument();
  });
});
