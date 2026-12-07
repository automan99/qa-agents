import test from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyRequest } from 'fastify';
import { loadConfig } from '../src/config.js';
import { assertJsonWrite } from '../src/origin.js';
import { TOKEN } from './helpers.js';

function request(origin: string, headers: Record<string, string> = {}): FastifyRequest {
  return {
    headers: {
      origin,
      'content-type': 'application/json',
      ...headers,
    },
  } as unknown as FastifyRequest;
}

test('allows the configured public origin behind a proxy', () => {
  const config = loadConfig({
    token: TOKEN,
    publicUrl: 'https://atd.example.com',
    trustProxy: true,
  });
  assert.doesNotThrow(() =>
    assertJsonWrite(
      request('https://atd.example.com', {
        host: 'atd.example.com',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'atd.example.com',
      }),
      config,
    ),
  );
});

test('rejects an unknown origin', () => {
  const config = loadConfig({
    token: TOKEN,
    publicUrl: 'https://atd.example.com',
    trustProxy: true,
  });
  assert.throws(
    () =>
      assertJsonWrite(
        request('https://evil.example', {
          host: 'atd.example.com',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'atd.example.com',
        }),
        config,
      ),
    (error: unknown) =>
      (error as { code?: string }).code === 'forbidden_origin',
  );
});

test('keeps the localhost dev origins without a public URL', () => {
  const config = loadConfig({ token: TOKEN });
  assert.doesNotThrow(() =>
    assertJsonWrite(
      request('http://localhost:5174', { host: 'localhost:5174' }),
      config,
    ),
  );
  assert.doesNotThrow(() =>
    assertJsonWrite(request('http://localhost:5173'), config),
  );
});
