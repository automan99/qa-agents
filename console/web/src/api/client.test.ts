import { beforeEach, describe, expect, it, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../test/msw';
import { ApiError, apiDelete, bootstrapToken, getToken } from './client';
import { getRun, getRuns } from './endpoints';
import { openEventStream } from './sse';

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('getToken', () => {
  it('persists a token from the URL to localStorage before requests', () => {
    window.history.replaceState({}, '', '/runs?token=t2');

    expect(getToken()).toBe('t2');
    expect(localStorage.getItem('atd-token')).toBe('t2');
  });

  it('falls back to the stored token', () => {
    localStorage.setItem('atd-token', 'stored');
    expect(getToken()).toBe('stored');
  });

  it('returns an empty string when no token is configured', () => {
    expect(getToken()).toBe('');
  });

  it('bootstraps the URL token before the router redirects', () => {
    window.history.replaceState({}, '', '/?token=boot');
    bootstrapToken();
    window.history.replaceState({}, '', '/runs');
    expect(getToken()).toBe('boot');
    expect(localStorage.getItem('atd-token')).toBe('boot');
  });
});

describe('api client', () => {
  it('sends the x-atd-token header on every request', async () => {
    localStorage.setItem('atd-token', 't1');
    let seenToken: string | null = null;
    server.use(
      http.get('/api/runs', ({ request }) => {
        seenToken = request.headers.get('x-atd-token');
        return HttpResponse.json({ items: [] });
      }),
    );

    await expect(getRuns()).resolves.toEqual({ items: [] });
    expect(seenToken).toBe('t1');
  });

  it('sends an empty JSON body on DELETE so write guards accept it', async () => {
    localStorage.setItem('atd-token', 't1');
    let contentType: string | null = null;
    let body = '';
    server.use(
      http.delete('/api/runs/P1/RUN-1/reviews/REV-1/marks/TC-001', async ({ request }) => {
        contentType = request.headers.get('content-type');
        body = await request.text();
        return HttpResponse.json({ ok: true });
      }),
    );

    await apiDelete('/api/runs/P1/RUN-1/reviews/REV-1/marks/TC-001');

    expect(contentType).toContain('application/json');
    expect(body).toBe('{}');
  });

  it('rejects with ApiError carrying status and server code', async () => {
    localStorage.setItem('atd-token', 't1');
    server.use(
      http.get('/api/runs/P1/RUN-1', () =>
        HttpResponse.json(
          { error: 'run_not_found', message: 'x' },
          { status: 404 },
        ),
      ),
    );

    const error = await getRun('P1', 'RUN-1').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(404);
    expect((error as ApiError).code).toBe('run_not_found');
    expect((error as ApiError).message).toBe('x');
  });
});

describe('openEventStream', () => {
  it('builds the SSE url with an encoded query token', () => {
    localStorage.setItem('atd-token', 't3');
    class FakeEventSource {
      static last: FakeEventSource | null = null;
      url: string;
      onmessage: ((event: MessageEvent) => void) | null = null;
      constructor(url: string) {
        this.url = url;
        FakeEventSource.last = this;
      }
      close() {
        /* noop */
      }
    }
    vi.stubGlobal('EventSource', FakeEventSource);

    try {
      openEventStream('P', 'R', () => {});
      expect(FakeEventSource.last?.url).toBe(
        '/api/events?projectId=P&runId=R&token=t3',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
