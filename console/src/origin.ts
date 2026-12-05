import type { FastifyRequest } from 'fastify';
import type { ConsoleConfig } from './config.js';
import { HttpError } from './errors.js';

export function assertJsonWrite(
  request: FastifyRequest,
  _config: ConsoleConfig,
): void {
  const contentType = String(
    request.headers['content-type'] ?? '',
  ).toLowerCase();
  if (!contentType.startsWith('application/json')) {
    throw new HttpError(
      415,
      'unsupported_media_type',
      'content-type must be application/json',
    );
  }

  const origin = request.headers.origin;
  if (!origin) {
    return;
  }

  const allowed = new Set<string>();
  const host = request.headers.host;
  if (host) {
    allowed.add(`http://${host}`);
    const colon = host.lastIndexOf(':');
    const port = colon === -1 ? '80' : host.slice(colon + 1);
    allowed.add(`http://localhost:${port}`);
    allowed.add(`http://127.0.0.1:${port}`);
  }
  const devOrigin = process.env.ATD_CONSOLE_DEV_ORIGIN;
  if (devOrigin) {
    allowed.add(devOrigin);
  }
  // Default Vite dev server origins (the proxy may rewrite Host).
  allowed.add('http://localhost:5173');
  allowed.add('http://127.0.0.1:5173');
  if (!allowed.has(origin)) {
    throw new HttpError(403, 'forbidden_origin', 'origin not allowed');
  }
}
