/** 确定性渲染器共享辅助函数。 */
import { Obj, isDict, pyStr } from './coverage-core.js';

export function rows(artifacts: Obj, artifactType: string, field: string): Obj[] {
  const artifact = artifacts[artifactType];
  if (!isDict(artifact)) return [];
  const rows = artifact[field];
  if (!Array.isArray(rows)) return [];
  return rows.filter(isDict);
}

export function escapeCell(value: unknown): string {
  const text = pyStr(value);
  return text
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ');
}

export function intValue(value: unknown): number {
  if (typeof value === 'boolean' || typeof value !== 'number' || !Number.isInteger(value)) return 0;
  return value;
}

export function ratioText(value: unknown): string {
  const numeric = typeof value === 'boolean' ? (value ? 1 : 0) : Number(value);
  if (Number.isNaN(numeric)) return '0.0%';
  return (numeric * 100).toFixed(1) + '%';
}
