export interface FilterGroup {
  key: string;
  label: string;
  options: string[];
  /** Optional display labels for raw option values (e.g. risk levels). */
  labels?: Record<string, string>;
}

export interface ArtifactFiltersProps {
  groups: FilterGroup[];
  selected: Record<string, string | undefined>;
  onSelect: (group: string, value: string | undefined) => void;
}

function chipClass(active: boolean): string {
  return [
    'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
    active
      ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
      : 'border-[var(--border)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]',
  ].join(' ');
}

/** Single-select chip filters shared by the test point and case views. */
export function ArtifactFilters({
  groups,
  selected,
  onSelect,
}: ArtifactFiltersProps) {
  const visible = groups.filter((group) => group.options.length > 0);
  if (visible.length === 0) {
    return null;
  }

  return (
    <div
      role="group"
      aria-label="筛选"
      className="flex flex-wrap items-center gap-x-4 gap-y-2"
    >
      {visible.map((group) => {
        const activeValue = selected[group.key];
        return (
          <div
            key={group.key}
            className="flex flex-wrap items-center gap-1.5"
          >
            <span className="text-xs text-[var(--text-muted)]">
              {group.label}
            </span>
            {group.options.map((option) => {
              const active = activeValue === option;
              return (
                <button
                  key={option}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    onSelect(group.key, active ? undefined : option)
                  }
                  className={chipClass(active)}
                >
                  {group.labels?.[option] ?? option}
                </button>
              );
            })}
            {activeValue ? (
              <button
                type="button"
                aria-label={`清除${group.label}筛选`}
                onClick={() => onSelect(group.key, undefined)}
                className={chipClass(false)}
              >
                清除
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
