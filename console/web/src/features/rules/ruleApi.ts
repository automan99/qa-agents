import { ApiError, getToken } from '../../api/client';
import type { RuleSaveRequest, RuleSaveResult } from '../../api/types';

function absoluteUrl(path: string): string {
  if (typeof window !== 'undefined') {
    return new URL(path, window.location.origin).toString();
  }
  return path;
}

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(absoluteUrl(path), {
    method: 'POST',
    headers: {
      'x-atd-token': getToken(),
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function toApiError(response: Response): Promise<ApiError> {
  const payload = await readJson(response);
  let code = 'http_error';
  let message = response.statusText || `HTTP ${response.status}`;
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    if (typeof record.error === 'string' && record.error) {
      code = record.error;
    }
    if (typeof record.message === 'string' && record.message) {
      message = record.message;
    }
  }
  return new ApiError(response.status, code, message);
}

function parseConflictResult(payload: unknown): RuleSaveResult {
  const record =
    payload && typeof payload === 'object'
      ? (payload as Record<string, unknown>)
      : {};
  const conflicts = Array.isArray(record.conflicts)
    ? record.conflicts.map(String)
    : [];
  return { ok: false, conflicts };
}

/**
 * Saves a rule through the Plan 2 API. The shared apiPost throws on non-2xx
 * and drops the 409 body, so this slice-local wrapper keeps the server's
 * conflict strings visible to the editor.
 */
export async function saveRule(
  request: RuleSaveRequest,
): Promise<RuleSaveResult> {
  const response = await post('/api/rules', request);
  if (response.ok) {
    return (await response.json()) as RuleSaveResult;
  }
  if (response.status === 409) {
    return parseConflictResult(await readJson(response));
  }
  throw await toApiError(response);
}

export async function setRuleEnabled(
  id: string,
  enabled: boolean,
): Promise<RuleSaveResult> {
  const response = await post(
    `/api/rules/${encodeURIComponent(id)}/enabled`,
    { enabled },
  );
  if (response.ok) {
    return (await response.json()) as RuleSaveResult;
  }
  if (response.status === 409) {
    return parseConflictResult(await readJson(response));
  }
  throw await toApiError(response);
}
