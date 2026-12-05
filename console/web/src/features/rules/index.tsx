import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { RuleView } from '../../api/types';
import { Button } from '../../ui/Button';
import { PageHeader } from '../../ui/PageHeader';
import { Tabs } from '../../ui/Tabs';
import { ConflictsView } from './ConflictsView';
import { EffectiveRulesView } from './EffectiveRulesView';
import { RuleEditorDrawer } from './RuleEditorDrawer';
import { RulesLibrary } from './RulesLibrary';

const TABS = [
  { id: 'library', label: '规则库' },
  { id: 'effective', label: '生效视图' },
  { id: 'conflicts', label: '冲突与告警' },
];

interface EditorState {
  mode: 'edit' | 'new';
  rule?: RuleView;
}

export function RulesPage() {
  const [tab, setTab] = useState('library');
  const [editor, setEditor] = useState<EditorState | null>(null);
  const queryClient = useQueryClient();

  function closeEditor() {
    setEditor(null);
  }

  function handleSaved() {
    setEditor(null);
    void queryClient.invalidateQueries({ queryKey: ['rules'] });
  }

  return (
    <div>
      <PageHeader
        title="规则"
        description="浏览规则库、查看当前生效规则与冲突告警。"
        actions={
          <Button onClick={() => setEditor({ mode: 'new' })}>新建规则</Button>
        }
      />
      <Tabs tabs={TABS} value={tab} onChange={setTab} />
      <div className="mt-4">
        {tab === 'library' ? (
          <RulesLibrary
            onEdit={(rule) => setEditor({ mode: 'edit', rule })}
          />
        ) : null}
        {tab === 'effective' ? <EffectiveRulesView /> : null}
        {tab === 'conflicts' ? <ConflictsView /> : null}
      </div>
      {editor ? (
        <RuleEditorDrawer
          key={editor.mode === 'edit' ? `edit-${editor.rule?.id ?? ''}` : 'new'}
          mode={editor.mode}
          rule={editor.rule}
          onClose={closeEditor}
          onSaved={handleSaved}
        />
      ) : null}
    </div>
  );
}
