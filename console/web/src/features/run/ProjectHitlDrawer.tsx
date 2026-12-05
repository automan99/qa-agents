import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getProjectHitl, setProjectHitl } from '../../api/endpoints';
import type { HitlConfig } from '../../api/types';
import { Button } from '../../ui/Button';
import { Drawer } from '../../ui/Drawer';
import { Spinner } from '../../ui/Spinner';
import { Toggle } from '../../ui/Toggle';
import { apiErrorMessage } from '../artifacts/format';

const STAGES: { key: keyof HitlConfig; label: string }[] = [
  { key: 'requirement', label: '需求确认' },
  { key: 'strategy', label: '策略确认' },
  { key: 'test_points', label: '测试点确认' },
  { key: 'cases', label: '用例确认' },
];

const DEFAULT_FORM: HitlConfig = {
  requirement: false,
  strategy: false,
  test_points: false,
  cases: true,
};

export interface ProjectHitlDrawerProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
}

export function ProjectHitlDrawer({
  open,
  onClose,
  projectId,
}: ProjectHitlDrawerProps) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['hitl', projectId],
    queryFn: () => getProjectHitl(projectId),
    enabled: open,
  });
  const [form, setForm] = useState<HitlConfig>(DEFAULT_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open && query.data) {
      setForm(query.data.config);
      setError(null);
    }
  }, [open, query.data]);

  async function save(): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      await setProjectHitl(projectId, { ...form });
      await queryClient.invalidateQueries({
        queryKey: ['hitl', projectId],
      });
      onClose();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : '保存项目默认失败',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Drawer open={open} onClose={onClose} title="项目默认">
      {query.isPending ? (
        <Spinner label="加载项目默认" />
      ) : query.isError ? (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {apiErrorMessage(query.error, '项目默认加载失败')}
        </p>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-[var(--text-muted)]">
            只影响之后新建的运行；当前运行使用创建时的 HITL 快照。
          </p>
          <div className="space-y-3">
            {STAGES.map((stage) => (
              <div
                key={stage.key}
                className="flex items-center justify-between gap-3"
              >
                <span className="text-sm">{stage.label}</span>
                <Toggle
                  checked={form[stage.key]}
                  onChange={(value) =>
                    setForm((current) => ({
                      ...current,
                      [stage.key]: value,
                    }))
                  }
                  disabled={saving}
                  label={stage.label}
                />
              </div>
            ))}
          </div>
          {error ? (
            <p role="alert" className="text-sm text-[var(--danger)]">
              {error}
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            <Button
              onClick={() => {
                void save();
              }}
              disabled={saving}
            >
              {saving ? '保存中' : '保存'}
            </Button>
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              取消
            </Button>
          </div>
        </div>
      )}
    </Drawer>
  );
}
