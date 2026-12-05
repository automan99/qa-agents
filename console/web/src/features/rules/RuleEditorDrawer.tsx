import { useState } from 'react';
import { ApiError } from '../../api/client';
import type { RuleView } from '../../api/types';
import { Button } from '../../ui/Button';
import { Drawer } from '../../ui/Drawer';
import { RuleForm } from './RuleForm';
import { RuleYaml } from './RuleYaml';
import { saveRule } from './ruleApi';
import { draftFromRule, draftToYaml, yamlToDraft } from './ruleDraft';
import type { RuleDraft } from './ruleDraft';

export interface RuleEditorDrawerProps {
  mode: 'edit' | 'new';
  rule?: RuleView;
  onClose: () => void;
  onSaved: (rule: RuleView) => void;
}

type EditorView = 'form' | 'yaml';

export function RuleEditorDrawer({
  mode,
  rule,
  onClose,
  onSaved,
}: RuleEditorDrawerProps) {
  const [draft, setDraft] = useState<RuleDraft>(() =>
    draftFromRule(mode === 'edit' ? rule : undefined),
  );
  const [view, setView] = useState<EditorView>('form');
  const [yamlText, setYamlText] = useState('');
  const [yamlError, setYamlError] = useState('');
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const title = mode === 'edit' && rule ? `编辑规则 ${rule.id}` : '新建规则';

  function showConflicts(next: string[]) {
    setConflicts(
      next.length > 0 ? next : ['规则保存被服务端拒绝，但未返回冲突详情'],
    );
  }

  function showForm() {
    if (view === 'yaml') {
      try {
        setDraft(yamlToDraft(yamlText));
        setYamlError('');
      } catch (parseError) {
        setYamlError(
          parseError instanceof Error ? parseError.message : 'YAML 解析失败',
        );
        return;
      }
    }
    setView('form');
  }

  function showYaml() {
    setYamlText(draftToYaml(draft));
    setYamlError('');
    setView('yaml');
  }

  async function handleSave() {
    setError('');
    setConflicts([]);

    let next = draft;
    if (view === 'yaml') {
      try {
        next = yamlToDraft(yamlText);
        setDraft(next);
        setYamlError('');
      } catch (parseError) {
        setYamlError(
          parseError instanceof Error ? parseError.message : 'YAML 解析失败',
        );
        return;
      }
    }

    if (typeof next.id !== 'string' || !next.id.trim()) {
      setError('规则 ID 不能为空');
      return;
    }

    setSaving(true);
    try {
      const result = await saveRule({ rule: next });
      if (result.ok) {
        onSaved(result.rule);
      } else {
        showConflicts(result.conflicts);
      }
    } catch (saveError) {
      if (saveError instanceof ApiError && saveError.status === 409) {
        showConflicts([saveError.message]);
      } else {
        setError(
          saveError instanceof Error ? saveError.message : '保存规则失败',
        );
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Drawer open onClose={onClose} title={title}>
      <div className="flex flex-col gap-4">
        <div role="group" aria-label="编辑视图" className="flex gap-1">
          <Button
            size="sm"
            variant={view === 'form' ? 'primary' : 'secondary'}
            aria-pressed={view === 'form'}
            onClick={showForm}
          >
            表单
          </Button>
          <Button
            size="sm"
            variant={view === 'yaml' ? 'primary' : 'secondary'}
            aria-pressed={view === 'yaml'}
            onClick={showYaml}
          >
            YAML
          </Button>
        </div>

        {mode === 'edit' && rule?.source === 'shipped' ? (
          <div
            role="note"
            className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--text-muted)]"
          >
            内置规则文件只读；保存会在项目覆盖层创建同 ID 的{' '}
            {rule.scope === 'project' ? 'user' : 'project'} 规则，
            不会修改内置文件。
          </div>
        ) : null}

        {view === 'form' ? (
          <RuleForm value={draft} onChange={setDraft} />
        ) : (
          <RuleYaml
            value={yamlText}
            onChange={setYamlText}
            error={yamlError}
          />
        )}

        {error ? (
          <div
            role="alert"
            className="rounded-[var(--radius)] border border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 text-sm text-[var(--text)]"
          >
            {error}
          </div>
        ) : null}

        {conflicts.length > 0 ? (
          <div
            role="alert"
            aria-label="保存冲突"
            className="rounded-[var(--radius)] border border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 text-sm text-[var(--text)]"
          >
            <h3 className="mb-1 font-semibold text-[var(--danger)]">
              规则保存被拒绝
            </h3>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {conflicts.map((conflict, index) => (
                <li key={`${index}-${conflict}`}>{conflict}</li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-[var(--text-muted)]">
              冲突未被绕过；请调整规则后重试。
            </p>
          </div>
        ) : null}

        <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button
            disabled={saving}
            onClick={() => {
              void handleSave();
            }}
          >
            {saving ? '保存中' : '保存'}
          </Button>
        </div>
      </div>
    </Drawer>
  );
}
