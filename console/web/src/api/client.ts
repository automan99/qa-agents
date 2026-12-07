const TOKEN_KEY = 'atd-token';

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function readUrlToken(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return new URL(window.location.href).searchParams.get('token');
  } catch {
    return null;
  }
}

function readStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getToken(): string {
  const fromUrl = readUrlToken();
  if (fromUrl) {
    try {
      window.localStorage.setItem(TOKEN_KEY, fromUrl);
    } catch {
      // Storage may be unavailable (private mode); the token still applies.
    }
    return fromUrl;
  }
  const stored = readStoredToken();
  if (stored) {
    return stored;
  }
  const fallback = import.meta.env.VITE_ATD_CONSOLE_TOKEN;
  return typeof fallback === 'string' ? fallback : '';
}

/**
 * Persist a `?token=` from the initial URL before the router can redirect
 * away from it. The SPA redirects `/` to `/runs`, so the token would
 * otherwise be lost before the first request reads it.
 */
export function bootstrapToken(): void {
  getToken();
}

function absoluteUrl(path: string): string {
  if (/^https?:\/\//.test(path)) {
    return path;
  }
  if (typeof window !== 'undefined') {
    return new URL(path, window.location.origin).toString();
  }
  return path;
}

let unauthorizedHandler: (() => void) | null = null;

/** AuthGate 注册：OAuth 模式下 API 返回 401 时跳转 TP 登录。 */
export function setUnauthorizedHandler(
  handler: (() => void) | null,
): void {
  unauthorizedHandler = handler;
}

async function request<T>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = { 'x-atd-token': getToken() };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  const response = await fetch(absoluteUrl(path), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    let code = 'http_error';
    let message = response.statusText || `HTTP ${response.status}`;
    try {
      const payload = (await response.json()) as {
        error?: unknown;
        message?: unknown;
      };
      if (typeof payload.error === 'string' && payload.error) {
        code = payload.error;
      }
      if (typeof payload.message === 'string' && payload.message) {
        message = payload.message;
      }
    } catch {
      // Error body was not JSON; keep the HTTP status text.
    }
    if (response.status === 401 && unauthorizedHandler) {
      unauthorizedHandler();
    }
    throw new ApiError(response.status, code, message);
  }
  return (await response.json()) as T;
}

export function apiGet<T>(path: string): Promise<T> {
  return request<T>('GET', path);
}

export function apiPost<T>(path: string, body: unknown): Promise<T> {
  return request<T>('POST', path, body);
}

export function apiPut<T>(path: string, body: unknown): Promise<T> {
  return request<T>('PUT', path, body);
}

export function apiDelete<T>(path: string): Promise<T> {
  // Delete routes share the JSON write guard with other writes, so send an
  // empty JSON object even though the payload is not meaningful.
  return request<T>('DELETE', path, {});
}
