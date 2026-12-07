/** TP 登录后的服务端会话与 Cookie 工具。 */
import { randomBytes } from 'node:crypto';

export interface SessionUser {
  id: string;
  name: string;
  email: string | null;
}

export interface SessionRecord {
  id: string;
  user: SessionUser;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface SessionStoreOptions {
  now?: () => number;
  idleMs?: number;
  absoluteMs?: number;
  maxSessions?: number;
}

const DEFAULT_IDLE_MS = 8 * 60 * 60 * 1000;
const DEFAULT_ABSOLUTE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_SESSIONS = 1000;

export class SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly now: () => number;
  private readonly idleMs: number;
  private readonly absoluteMs: number;
  private readonly maxSessions: number;

  constructor(options: SessionStoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    this.absoluteMs = options.absoluteMs ?? DEFAULT_ABSOLUTE_MS;
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  }

  create(user: SessionUser): { id: string; expiresAt: number } {
    const now = this.now();
    const id = randomBytes(32).toString('base64url');
    const expiresAt = Math.min(now + this.idleMs, now + this.absoluteMs);
    this.sessions.set(id, {
      id,
      user,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
    });
    this.prune(now);
    return { id, expiresAt };
  }

  get(id: string): SessionRecord | null {
    if (!id) {
      return null;
    }
    const now = this.now();
    const record = this.sessions.get(id);
    if (!record) {
      return null;
    }
    if (record.expiresAt <= now) {
      this.sessions.delete(id);
      return null;
    }
    record.lastSeenAt = now;
    record.expiresAt = Math.min(
      now + this.idleMs,
      record.createdAt + this.absoluteMs,
    );
    return record;
  }

  destroy(id: string): void {
    this.sessions.delete(id);
  }

  private prune(now: number): void {
    if (this.sessions.size <= this.maxSessions) {
      return;
    }
    for (const [id, record] of this.sessions) {
      if (record.expiresAt <= now) {
        this.sessions.delete(id);
      }
    }
    while (this.sessions.size > this.maxSessions) {
      let oldestId: string | null = null;
      let oldestSeen = Number.POSITIVE_INFINITY;
      for (const [id, record] of this.sessions) {
        if (record.lastSeenAt < oldestSeen) {
          oldestSeen = record.lastSeenAt;
          oldestId = id;
        }
      }
      if (oldestId === null) {
        break;
      }
      this.sessions.delete(oldestId);
    }
  }
}

export const SESSION_COOKIE = 'atd_session';

export function parseCookieHeader(
  header: string | undefined,
): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) {
    return cookies;
  }
  for (const part of header.split(';')) {
    const equals = part.indexOf('=');
    if (equals <= 0) {
      continue;
    }
    const name = part.slice(0, equals).trim();
    if (!name) {
      continue;
    }
    const value = part.slice(equals + 1).trim();
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

export function serializeSessionCookie(
  id: string,
  options: { secure: boolean },
): string {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(id)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=28800',
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function serializeClearSessionCookie(): string {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}
