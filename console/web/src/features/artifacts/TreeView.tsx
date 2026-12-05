import { useState } from 'react';
import type { TreeNode } from '../../api/types';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorState } from '../../ui/ErrorState';
import { Spinner } from '../../ui/Spinner';
import { apiErrorMessage, riskText, riskTone } from './format';
import { useTree } from './useTree';
import type { TreeType } from './useTree';

export interface TreeViewProps {
  projectId: string;
  runId: string;
  type: TreeType;
  selectedId?: string;
  onSelect?: (node: TreeNode | null) => void;
}

interface TreeNodesProps {
  nodes: TreeNode[];
  depth: number;
  root: boolean;
  selectedId?: string;
  onSelect?: (node: TreeNode | null) => void;
  collapsed: Set<string>;
  onToggle: (id: string) => void;
}

function TreeNodes({
  nodes,
  depth,
  root,
  selectedId,
  onSelect,
  collapsed,
  onToggle,
}: TreeNodesProps) {
  return (
    <ul
      role={root ? 'tree' : 'group'}
      aria-label={root ? '产物层级树' : undefined}
      className={
        root
          ? 'space-y-0.5'
          : 'ml-4 space-y-0.5 border-l border-[var(--border)] pl-2'
      }
    >
      {nodes.map((node) => {
        const children = node.children ?? [];
        const hasChildren = children.length > 0;
        const isCollapsed = collapsed.has(node.id);
        const isSelected = selectedId === node.id;
        return (
          <li
            key={node.id}
            role="treeitem"
            aria-level={depth}
            aria-expanded={hasChildren ? !isCollapsed : undefined}
            aria-selected={isSelected}
          >
            <div className="flex flex-wrap items-center gap-1.5 py-0.5">
              {hasChildren ? (
                <button
                  type="button"
                  aria-label={`${isCollapsed ? '展开' : '折叠'} ${node.label}`}
                  aria-expanded={!isCollapsed}
                  onClick={() => onToggle(node.id)}
                  className="w-5 shrink-0 rounded-[var(--radius)] text-center text-xs text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
                >
                  {isCollapsed ? '▸' : '▾'}
                </button>
              ) : (
                <span aria-hidden="true" className="w-5 shrink-0" />
              )}
              <button
                type="button"
                aria-pressed={isSelected}
                onClick={() => onSelect?.(isSelected ? null : node)}
                className={[
                  'rounded-[var(--radius)] px-1.5 py-0.5 text-left text-sm transition-colors',
                  isSelected
                    ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                    : 'hover:bg-[var(--surface-muted)]',
                ].join(' ')}
              >
                {node.label}
              </button>
              <Badge tone="neutral">{node.count} 项</Badge>
              {node.riskLevel ? (
                <Badge tone={riskTone(node.riskLevel)}>
                  {riskText(node.riskLevel)}
                </Badge>
              ) : null}
            </div>
            {hasChildren && !isCollapsed ? (
              <TreeNodes
                nodes={children}
                depth={depth + 1}
                root={false}
                selectedId={selectedId}
                onSelect={onSelect}
                collapsed={collapsed}
                onToggle={onToggle}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function TreeView({
  projectId,
  runId,
  type,
  selectedId,
  onSelect,
}: TreeViewProps) {
  const query = useTree(projectId, runId, type);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  if (query.isPending) {
    return <Spinner label="加载层级树" />;
  }
  if (query.isError) {
    return (
      <ErrorState
        message={apiErrorMessage(query.error, '层级树加载失败')}
        retry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const roots = query.data?.roots ?? [];
  if (roots.length === 0) {
    return (
      <EmptyState
        title="暂无层级数据"
        description="该产物缺少可用的特性、分层或需求信息。"
      />
    );
  }

  function toggle(id: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[var(--text-muted)]">
          层级筛选
        </span>
        {selectedId ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onSelect?.(null)}
          >
            清除选择
          </Button>
        ) : null}
      </div>
      <TreeNodes
        nodes={roots}
        depth={1}
        root
        selectedId={selectedId}
        onSelect={onSelect}
        collapsed={collapsed}
        onToggle={toggle}
      />
    </div>
  );
}
