export const SCOPE_ORDER = ['global', 'domain', 'project', 'user'] as const;

export const SCOPE_LABELS: Record<string, string> = {
  global: '全局',
  domain: '领域',
  project: '项目',
  user: '用户',
};

export const TYPE_ORDER = [
  'mandatory',
  'default',
  'supplementary',
  'forbidden',
] as const;

export const TYPE_LABELS: Record<string, string> = {
  mandatory: '强制',
  default: '默认',
  supplementary: '补充',
  forbidden: '禁止',
};

export function scopeLabel(scope: string): string {
  return SCOPE_LABELS[scope] ?? scope;
}

export function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}
