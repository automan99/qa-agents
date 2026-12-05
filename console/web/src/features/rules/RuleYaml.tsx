export interface RuleYamlProps {
  value: string;
  onChange: (value: string) => void;
  error?: string;
}

export function RuleYaml({ value, onChange, error }: RuleYamlProps) {
  return (
    <div className="flex flex-col gap-2">
      <label
        htmlFor="rule-yaml"
        className="text-sm font-medium"
      >
        规则 YAML
      </label>
      <textarea
        id="rule-yaml"
        aria-label="规则 YAML"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={22}
        spellCheck={false}
        className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-xs text-[var(--text)]"
      />
      {error ? (
        <p role="alert" className="text-xs text-[var(--danger)]">
          {error}
        </p>
      ) : (
        <p className="text-xs text-[var(--text-muted)]">
          未识别的字段会原样保留并随保存写回。
        </p>
      )}
    </div>
  );
}
