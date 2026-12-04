import { useState } from 'react';
import { PageHeader } from '../../ui/PageHeader';
import { Tabs } from '../../ui/Tabs';
import { ConflictsView } from './ConflictsView';
import { EffectiveRulesView } from './EffectiveRulesView';
import { RulesLibrary } from './RulesLibrary';

const TABS = [
  { id: 'library', label: '规则库' },
  { id: 'effective', label: '生效视图' },
  { id: 'conflicts', label: '冲突与告警' },
];

export function RulesPage() {
  const [tab, setTab] = useState('library');

  return (
    <div>
      <PageHeader
        title="规则"
        description="浏览规则库、查看当前生效规则与冲突告警。"
      />
      <Tabs tabs={TABS} value={tab} onChange={setTab} />
      <div className="mt-4">
        {tab === 'library' ? <RulesLibrary /> : null}
        {tab === 'effective' ? <EffectiveRulesView /> : null}
        {tab === 'conflicts' ? <ConflictsView /> : null}
      </div>
    </div>
  );
}
