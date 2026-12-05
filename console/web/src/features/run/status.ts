import type { RunStatus } from '../../api/types';
import type { BadgeTone } from '../../ui/Badge';

const STATUS_LABELS: Record<string, string> = {
  passed: '通过',
  pass: '通过',
  succeeded: '通过',
  success: '通过',
  completed: '已完成',
  complete: '已完成',
  done: '已完成',
  running: '进行中',
  in_progress: '进行中',
  active: '进行中',
  started: '进行中',
  pending: '待定',
  queued: '待定',
  waiting: '待定',
  awaiting_review: '待评审',
  blocked: '已阻塞',
  failed: '失败',
  failure: '失败',
  fail: '失败',
  error: '出错',
  skipped: '跳过',
  cancelled: '已取消',
  canceled: '已取消',
};

/** Human label for a phase/agent/gate status. Never color-only. */
export function statusLabel(status: string | null | undefined): string {
  if (!status) {
    return '未知';
  }
  return STATUS_LABELS[status.toLowerCase()] ?? status;
}

export function statusTone(status: string | null | undefined): BadgeTone {
  const normalized = (status ?? '').toLowerCase();
  if (
    normalized === 'passed' ||
    normalized === 'pass' ||
    normalized === 'succeeded' ||
    normalized === 'success' ||
    normalized === 'completed' ||
    normalized === 'complete' ||
    normalized === 'done'
  ) {
    return 'success';
  }
  if (
    normalized === 'running' ||
    normalized === 'in_progress' ||
    normalized === 'active' ||
    normalized === 'started'
  ) {
    return 'accent';
  }
  if (
    normalized === 'failed' ||
    normalized === 'failure' ||
    normalized === 'fail' ||
    normalized === 'error' ||
    normalized === 'blocked'
  ) {
    return 'danger';
  }
  if (
    normalized === 'pending' ||
    normalized === 'queued' ||
    normalized === 'waiting' ||
    normalized === 'awaiting_review'
  ) {
    return 'warning';
  }
  return 'neutral';
}

export function gateStatusLabel(status: string | null | undefined): string {
  if (!status) {
    return '待定';
  }
  const normalized = status.toLowerCase();
  if (normalized === 'pass' || normalized === 'passed') {
    return '通过';
  }
  return STATUS_LABELS[normalized] ?? status;
}

export function formatTime(value: string | null | undefined): string {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  try {
    return date.toLocaleString('zh-CN', { hour12: false });
  } catch {
    return value;
  }
}

const DESIGN_PHASES = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9'];
const CHANGE_PHASES = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7'];
const DESIGN_GATES = ['G1', 'G2', 'G3', 'G4', 'G5'];

export function phaseIds(status: RunStatus): string[] {
  const dag = (status.dag ?? '').toLowerCase();
  if (dag.includes('change')) {
    return CHANGE_PHASES;
  }
  const phaseKeys = Object.keys(status.phases ?? {});
  const hasChangePhase = phaseKeys.some((id) => /^C\d+$/.test(id));
  const hasDesignPhase = phaseKeys.some((id) => /^A\d+$/.test(id));
  if (hasChangePhase && !hasDesignPhase) {
    return CHANGE_PHASES;
  }
  return DESIGN_PHASES;
}

function naturalCompare(left: string, right: string): number {
  return left.localeCompare(right, 'zh-CN', { numeric: true });
}

export function gateIds(status: RunStatus): string[] {
  const keys = Object.keys(status.gates ?? {});
  const merged = Array.from(new Set([...DESIGN_GATES, ...keys]));
  return merged.sort(naturalCompare);
}
