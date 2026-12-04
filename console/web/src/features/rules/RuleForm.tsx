import { useState } from 'react';
import { Button } from '../../ui/Button';
import { Toggle } from '../../ui/Toggle';
import {
  SCOPE_LABELS,
  SCOPE_ORDER,
  TYPE_LABELS,
  TYPE_ORDER,
} from './ruleLabels';
import type { RuleDraft } from './ruleDraft';

export interface RuleFormProps {
  value: RuleDraft;
  onChange: (value: RuleDraft) => void;
}

function asString(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || value === undefined) {
    return '';
  }
  return String(value);
}

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

const FIELD_CLASS =
  'w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]';

interface ListEditorProps {
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
}

function ListEditor({ label, values, onChange }: ListEditorProps) {
  const [text, setText] = useState('');

  function add() {
    const next = text.trim();
    if (!next) {
      return;
    }
    onChange([...values, next]);
    setText('');
  }

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium">{label}</span>
      {values.length > 0 ? (
        <ul aria-label={`${label}列表`} className="flex flex-wrap gap-1">
          {values.map((item, index) => (
            <li
              key={`${item}-${index}`}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-xs"
            >
              <span>{item}</span>
              <button
                type="button"
                aria-label={`移除${label} ${item}`}
                onClick={() =>
                  onChange(values.filter((_, position) => position !== index))
                }
                className="text-[var(--text-muted)] hover:text-[var(--danger)]"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-[var(--text-muted)]">暂无{label}</p>
      )}
      <div className="flex gap-2">
        <input
          aria-label={`${label}内容`}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
          className={FIELD_CLASS}
        />
        <Button size="sm" variant="secondary" onClick={add} aria-label={`添加${label}`}>
          添加
        </Button>
      </div>
    </div>
  );
}

export function RuleForm({ value, onChange }: RuleFormProps) {
  function patch(next: RuleDraft) {
    onChange({ ...value, ...next });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          规则 ID
          <input
            aria-label="规则 ID"
            value={asString(value.id)}
            onChange={(event) => patch({ id: event.target.value })}
            className={FIELD_CLASS}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          名称
          <input
            aria-label="名称"
            value={asString(value.name)}
            onChange={(event) => patch({ name: event.target.value })}
            className={FIELD_CLASS}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          范围
          <select
            aria-label="范围"
            value={asString(value.scope)}
            onChange={(event) => patch({ scope: event.target.value })}
            className={FIELD_CLASS}
          >
            {SCOPE_ORDER.map((scope) => (
              <option key={scope} value={scope}>
                {SCOPE_LABELS[scope]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          类型
          <select
            aria-label="类型"
            value={asString(value.type)}
            onChange={(event) => patch({ type: event.target.value })}
            className={FIELD_CLASS}
          >
            {TYPE_ORDER.map((type) => (
              <option key={type} value={type}>
                {TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          优先级
          <input
            aria-label="优先级"
            type="number"
            value={typeof value.priority === 'number' ? value.priority : ''}
            onChange={(event) =>
              patch({
                priority:
                  event.target.value === '' ? 0 : Number(event.target.value),
              })
            }
            className={FIELD_CLASS}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          分类
          <input
            aria-label="分类"
            value={asString(value.category)}
            onChange={(event) => patch({ category: event.target.value })}
            className={FIELD_CLASS}
          />
        </label>
      </div>
      <div className="flex items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--border)] px-3 py-2">
        <span className="text-sm font-medium">启用</span>
        <Toggle
          checked={value.enabled !== false}
          onChange={(checked) => patch({ enabled: checked })}
          label="启用"
        />
      </div>
      <ListEditor
        label="条件"
        values={asList(value.condition)}
        onChange={(condition) => patch({ condition })}
      />
      <ListEditor
        label="指令"
        values={asList(value.instruction)}
        onChange={(instruction) => patch({ instruction })}
      />
      <ListEditor
        label="校验"
        values={asList(value.validation)}
        onChange={(validation) => patch({ validation })}
      />
    </div>
  );
}
