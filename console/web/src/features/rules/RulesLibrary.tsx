import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getRules } from '../../api/endpoints';
import type { RuleView } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { DataTable } from '../../ui/DataTable';
import type { DataTableColumn } from '../../ui/DataTable';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import {
  SCOPE_LABELS,
  SCOPE_ORDER,
  TYPE_LABELS,
  TYPE_ORDER,
  scopeLabel,
  typeLabel,
} from './ruleLabels';

export interface RulesLibraryProps {
  onEdit?: (rule: RuleView) => void;
}

type EnabledFilter = '' | 'enabled' | 'disabled';

function matchesSearch(rule: RuleView, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  return [rule.id, rule.name, rule.category, rule.file].some((value) =>
    value.toLowerCase().includes(needle),
  );
}

function sourceLabel(rule: RuleView): string {
  if (rule.source === 'shipped') {
    return rule.editable === false && rule.type !== 'mandatory'
      ? '内置（已覆盖）'
      : '内置';
  }
  if (rule.source === 'overlay') {
    return '项目覆盖';
  }
  return '—';
}

function readOnlyReason(rule: RuleView): string {
  if (rule.type === 'mandatory') {
    return '内置强制规则只读；请修改规则源或提出受控例外';
  }
  return '该内置规则已有项目覆盖；请编辑项目覆盖行';
}

export function RulesLibrary({ onEdit }: RulesLibraryProps) {
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['rules'],
    queryFn: getRules,
  });
  const [scope, setScope] = useState('');
  const [type, setType] = useState('');
  const [category, setCategory] = useState('');
  const [enabled, setEnabled] = useState<EnabledFilter>('');
  const [search, setSearch] = useState('');

  const rules = data?.items ?? [];
  const categories = useMemo(
    () =>
      Array.from(new Set(rules.map((rule) => rule.category).filter(Boolean))).sort(
        (a, b) => a.localeCompare(b),
      ),
    [rules],
  );

  const filtered = useMemo(
    () =>
      rules.filter((rule) => {
        if (scope && rule.scope !== scope) {
          return false;
        }
        if (type && rule.type !== type) {
          return false;
        }
        if (category && rule.category !== category) {
          return false;
        }
        if (enabled === 'enabled' && !rule.enabled) {
          return false;
        }
        if (enabled === 'disabled' && rule.enabled) {
          return false;
        }
        return matchesSearch(rule, search);
      }),
    [rules, scope, type, category, enabled, search],
  );

  if (isPending) {
    return <Spinner label="加载规则中" />;
  }

  if (error) {
    return (
      <ErrorState
        message={error instanceof Error ? error.message : '加载规则失败'}
        retry={() => {
          void refetch();
        }}
      />
    );
  }

  if (rules.length === 0) {
    return (
      <EmptyState
        title="暂无规则"
        description="规则库中还没有规则，可在右上角新建规则。"
      />
    );
  }

  const columns: DataTableColumn<RuleView>[] = [
    {
      key: 'id',
      header: 'ID',
      render: (rule) => (
        <span className="whitespace-nowrap font-mono text-[11px]">
          {rule.id}
        </span>
      ),
    },
    {
      key: 'name',
      header: '名称',
      render: (rule) => <span className="text-[12.5px]">{rule.name}</span>,
    },
    {
      key: 'scope',
      header: '范围',
      render: (rule) => (
        <Badge tone="accent">{scopeLabel(rule.scope)}</Badge>
      ),
    },
    {
      key: 'type',
      header: '类型',
      render: (rule) => (
        <span className="whitespace-nowrap text-[12.5px]">
          {typeLabel(rule.type)}
        </span>
      ),
    },
    {
      key: 'priority',
      header: '优先级',
      render: (rule) => <span className="tabular-nums">{rule.priority}</span>,
    },
    {
      key: 'enabled',
      header: '状态',
      render: (rule) =>
        rule.enabled ? (
          <Badge tone="success">启用</Badge>
        ) : (
          <Badge tone="neutral">停用</Badge>
        ),
    },
    {
      key: 'source',
      header: '来源',
      render: (rule) => (
        <Badge tone={rule.source === 'shipped' ? 'neutral' : 'accent'}>
          {sourceLabel(rule)}
        </Badge>
      ),
    },
    {
      key: 'file',
      header: '文件',
      render: (rule) => (
        <span className="whitespace-nowrap font-mono text-[10.5px] text-[var(--text-muted)]">
          {rule.file}
        </span>
      ),
    },
  ];

  if (onEdit) {
    columns.push({
      key: 'actions',
      header: '操作',
      render: (rule) => {
        const readOnly = rule.editable === false;
        return (
          <Button
            size="sm"
            variant="secondary"
            disabled={readOnly}
            title={readOnly ? readOnlyReason(rule) : undefined}
            onClick={() => onEdit(rule)}
            aria-label={`编辑规则 ${rule.id}`}
          >
            编辑
          </Button>
        );
      },
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-[var(--text-muted)]">
            范围
          </span>
          <div
            role="group"
            aria-label="范围筛选"
            className="flex flex-wrap gap-1"
          >
            <Button
              size="sm"
              variant={scope === '' ? 'primary' : 'secondary'}
              aria-pressed={scope === ''}
              onClick={() => setScope('')}
            >
              全部
            </Button>
            {SCOPE_ORDER.map((value) => (
              <Button
                key={value}
                size="sm"
                variant={scope === value ? 'primary' : 'secondary'}
                aria-pressed={scope === value}
                onClick={() => setScope(value)}
              >
                {SCOPE_LABELS[value]}
              </Button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            类型筛选
            <select
              aria-label="类型筛选"
              value={type}
              onChange={(event) => setType(event.target.value)}
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]"
            >
              <option value="">全部类型</option>
              {TYPE_ORDER.map((value) => (
                <option key={value} value={value}>
                  {TYPE_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            分类筛选
            <select
              aria-label="分类筛选"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]"
            >
              <option value="">全部分类</option>
              {categories.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            启用状态
            <select
              aria-label="启用筛选"
              value={enabled}
              onChange={(event) =>
                setEnabled(event.target.value as EnabledFilter)
              }
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]"
            >
              <option value="">全部状态</option>
              <option value="enabled">已启用</option>
              <option value="disabled">已停用</option>
            </select>
          </label>
          <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-xs text-[var(--text-muted)]">
            搜索
            <input
              aria-label="搜索规则"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="按 ID、名称、分类或文件搜索"
              className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]"
            />
          </label>
        </div>
      </div>
      <DataTable<RuleView>
        columns={columns}
        rows={filtered}
        getKey={(rule) => `${rule.source ?? 'unknown'}:${rule.scope}:${rule.id}`}
        resetKey={`${scope}|${type}|${category}|${enabled}|${search}`}
        empty={<EmptyState title="没有匹配的规则" />}
      />
    </div>
  );
}
