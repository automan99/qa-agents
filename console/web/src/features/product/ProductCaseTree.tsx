import type { ProductTreeNode } from './tree';

export interface ProductCaseTreeProps {
  nodes: ProductTreeNode[];
  selectedId: string;
  onSelect: (node: ProductTreeNode) => void;
}

function TreeRow({
  node,
  depth,
  selectedId,
  onSelect,
}: {
  node: ProductTreeNode;
  depth: number;
  selectedId: string;
  onSelect: (node: ProductTreeNode) => void;
}) {
  const selected = node.id === selectedId;
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => onSelect(node)}
        style={{ paddingLeft: `${8 + depth * 12}px` }}
        className={[
          'flex w-full items-center justify-between gap-2 rounded-[8px] py-1.5 pr-2 text-left text-[12.5px] transition-colors',
          selected
            ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-ink)]'
            : 'text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]',
        ].join(' ')}
      >
        <span className="truncate">{node.label}</span>
        <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-faint)]">
          {node.count}
        </span>
      </button>
      {node.children.length > 0 ? (
        <ul className="flex flex-col">
          {node.children.map((child) => (
            <TreeRow
              key={child.id}
              node={child}
              depth={depth + 1}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function ProductCaseTree({
  nodes,
  selectedId,
  onSelect,
}: ProductCaseTreeProps) {
  return (
    <ul aria-label="产品用例树" className="flex flex-col gap-0.5">
      {nodes.map((node) => (
        <TreeRow
          key={node.id}
          node={node}
          depth={0}
          selectedId={selectedId}
          onSelect={onSelect}
        />
      ))}
    </ul>
  );
}
