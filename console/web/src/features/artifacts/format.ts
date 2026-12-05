import { ApiError } from '../../api/client';
import type { BadgeTone } from '../../ui/Badge';

/** Render an optional scalar with a consistent em dash fallback. */
export function textOrDash(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim() ? value : '—';
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return '—';
}

/** Defensive string-array coercion for legacy artifacts. */
export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

export function riskText(level: string | undefined): string {
  switch ((level ?? '').toUpperCase()) {
    case 'LOW':
      return '低风险';
    case 'MEDIUM':
      return '中风险';
    case 'HIGH':
      return '高风险';
    case 'CRITICAL':
      return '严重风险';
    default:
      return '未评级';
  }
}

export function riskTone(level: string | undefined): BadgeTone {
  switch ((level ?? '').toUpperCase()) {
    case 'LOW':
      return 'success';
    case 'MEDIUM':
      return 'warning';
    case 'HIGH':
    case 'CRITICAL':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function priorityTone(priority: string | undefined): BadgeTone {
  const value = (priority ?? '').toUpperCase();
  if (['P0', 'CRITICAL', 'HIGH', '高'].includes(value)) {
    return 'danger';
  }
  if (['P1', 'MEDIUM', '中'].includes(value)) {
    return 'warning';
  }
  if (['P2', 'P3', 'LOW', '低'].includes(value)) {
    return 'success';
  }
  return 'neutral';
}

/** Render an unknown interface reference as a short human label. */
export function refLabel(ref: unknown): string {
  if (typeof ref === 'string') {
    return ref || '—';
  }
  if (typeof ref === 'number') {
    return String(ref);
  }
  if (ref && typeof ref === 'object') {
    const record = ref as Record<string, unknown>;
    for (const key of ['name', 'interface', 'endpoint', 'id', 'ref', 'path']) {
      const value = record[key];
      if (typeof value === 'string' && value) {
        return value;
      }
    }
    try {
      return JSON.stringify(ref);
    } catch {
      return '—';
    }
  }
  return '—';
}

/** Join interface references for table cells. */
export function refText(refs: unknown): string {
  if (!Array.isArray(refs) || refs.length === 0) {
    return '—';
  }
  const labels = refs.map(refLabel).filter((label) => label && label !== '—');
  return labels.length > 0 ? labels.join('、') : '—';
}

export function apiErrorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}
