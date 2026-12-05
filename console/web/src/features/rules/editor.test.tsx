import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../test/msw';
import { renderWithProviders } from '../../test/render';
import type { RuleView, RuleSaveRequest } from '../../api/types';
import { RulesPage } from './index';
import { draftFromRule, draftToYaml, yamlToDraft } from './ruleDraft';

const editableRule = {
  id: 'R-01',
  name: '必须校验',
  scope: 'global',
  type: 'mandatory',
  priority: 10,
  category: 'api',
  enabled: true,
  version: '1',
  condition: ['always'],
  instruction: ['执行全局校验'],
  validation: ['校验通过'],
  file: 'rules/global/R-01.yaml',
  source: 'shipped',
  editable: true,
  customField: '保留我',
  nestedMeta: { owner: 'qa' },
} as unknown as RuleView;

function serveRules(items: RuleView[] = [editableRule]) {
  server.use(http.get('/api/rules', () => HttpResponse.json({ items })));
}

async function openEditDrawer(id = 'R-01'): Promise<HTMLElement> {
  fireEvent.click(
    await screen.findByRole('button', { name: `编辑规则 ${id}` }),
  );
  return screen.getByRole('dialog', { name: `编辑规则 ${id}` });
}

describe('ruleDraft', () => {
  it('preserves unknown fields through a YAML round-trip', () => {
    const draft = draftFromRule(editableRule);

    expect(draft.file).toBeUndefined();
    expect(draft.source).toBeUndefined();
    expect(draft.editable).toBeUndefined();
    expect(draft.customField).toBe('保留我');

    const parsed = yamlToDraft(draftToYaml(draft));

    expect(parsed.id).toBe('R-01');
    expect(parsed.name).toBe('必须校验');
    expect(parsed.priority).toBe(10);
    expect(parsed.enabled).toBe(true);
    expect(parsed.condition).toEqual(['always']);
    expect(parsed.customField).toBe('保留我');
    expect(parsed.nestedMeta).toEqual({ owner: 'qa' });
  });

  it('builds a new draft scoped to the user', () => {
    const draft = draftFromRule();

    expect(draft.scope).toBe('user');
    expect(draft.enabled).toBe(true);
    expect(draft.id).toBe('');
  });
});

describe('rule editor drawer', () => {
  it('loads the existing rule values into the form', async () => {
    serveRules();
    renderWithProviders(<RulesPage />);

    await openEditDrawer();

    expect(screen.getByLabelText('规则 ID')).toHaveValue('R-01');
    expect(screen.getByLabelText('名称')).toHaveValue('必须校验');
    expect(screen.getByLabelText('范围')).toHaveValue('global');
    expect(screen.getByLabelText('类型')).toHaveValue('mandatory');
    expect(screen.getByLabelText('优先级')).toHaveValue(10);
    expect(screen.getByLabelText('分类')).toHaveValue('api');
    expect(screen.getByRole('switch', { name: '启用' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByText('执行全局校验')).toBeInTheDocument();
  });

  it('explains that editing a shipped rule writes a project override', async () => {
    serveRules([
      {
        ...editableRule,
        type: 'default',
        source: 'shipped',
        editable: true,
      },
    ]);
    renderWithProviders(<RulesPage />);

    await openEditDrawer();

    expect(screen.getByRole('note')).toHaveTextContent(
      '项目覆盖层创建同 ID 的 project 规则',
    );
  });

  it('toggles to YAML and shows the rule id', async () => {
    serveRules();
    renderWithProviders(<RulesPage />);

    await openEditDrawer();
    fireEvent.click(screen.getByRole('button', { name: 'YAML' }));

    const textarea = screen.getByLabelText('规则 YAML');
    expect((textarea as HTMLTextAreaElement).value).toContain('id: R-01');
    expect((textarea as HTMLTextAreaElement).value).toContain(
      'customField: 保留我',
    );
  });

  it('saves form edits and refreshes the list', async () => {
    let current: RuleView[] = [editableRule];
    const bodies: RuleSaveRequest[] = [];
    server.use(
      http.get('/api/rules', () => HttpResponse.json({ items: current })),
      http.post('/api/rules', async ({ request }) => {
        const body = (await request.json()) as RuleSaveRequest;
        bodies.push(body);
        const saved = {
          ...editableRule,
          ...(body.rule as Partial<RuleView>),
        } as RuleView;
        current = [saved];
        return HttpResponse.json({ ok: true, rule: saved });
      }),
    );
    renderWithProviders(<RulesPage />);

    await openEditDrawer();
    fireEvent.change(screen.getByLabelText('名称'), {
      target: { value: '更新后的规则' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByText('更新后的规则')).toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: '编辑规则 R-01' }),
    ).not.toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    expect((bodies[0].rule as Record<string, unknown>).name).toBe(
      '更新后的规则',
    );
  });

  it('renders a 409 conflict and keeps the drawer open', async () => {
    serveRules();
    server.use(
      http.post('/api/rules', () =>
        HttpResponse.json(
          {
            ok: false,
            conflicts: ['cannot change rule scope for R-01'],
          },
          { status: 409 },
        ),
      ),
    );
    renderWithProviders(<RulesPage />);

    await openEditDrawer();
    fireEvent.change(screen.getByLabelText('名称'), {
      target: { value: '冲突规则' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(
      await screen.findByText('cannot change rule scope for R-01'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('dialog', { name: '编辑规则 R-01' }),
    ).toBeInTheDocument();
  });

  it('disabling a mandatory rule sends enabled false and shows the server conflict', async () => {
    serveRules();
    const bodies: RuleSaveRequest[] = [];
    server.use(
      http.post('/api/rules', async ({ request }) => {
        bodies.push((await request.json()) as RuleSaveRequest);
        return HttpResponse.json(
          {
            ok: false,
            conflicts: [
              'cannot disable mandatory rule R-01 without confirmDowngrade',
            ],
          },
          { status: 409 },
        );
      }),
    );
    renderWithProviders(<RulesPage />);

    await openEditDrawer();
    fireEvent.click(screen.getByRole('switch', { name: '启用' }));
    expect(screen.getByRole('switch', { name: '启用' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(
      await screen.findByText(
        'cannot disable mandatory rule R-01 without confirmDowngrade',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('dialog', { name: '编辑规则 R-01' }),
    ).toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    expect((bodies[0].rule as Record<string, unknown>).enabled).toBe(false);
    expect(bodies.every((body) => body.confirmDowngrade !== true)).toBe(true);
  });

  it('preserves unknown fields across form and YAML round-trips', async () => {
    let current: RuleView[] = [editableRule];
    const bodies: RuleSaveRequest[] = [];
    server.use(
      http.get('/api/rules', () => HttpResponse.json({ items: current })),
      http.post('/api/rules', async ({ request }) => {
        const body = (await request.json()) as RuleSaveRequest;
        bodies.push(body);
        const saved = {
          ...editableRule,
          ...(body.rule as Partial<RuleView>),
        } as RuleView;
        current = [saved];
        return HttpResponse.json({ ok: true, rule: saved });
      }),
    );
    renderWithProviders(<RulesPage />);

    await openEditDrawer();
    fireEvent.change(screen.getByLabelText('名称'), {
      target: { value: '改名规则' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'YAML' }));

    const textarea = screen.getByLabelText('规则 YAML') as HTMLTextAreaElement;
    expect(textarea.value).toContain('customField: 保留我');
    expect(textarea.value).toContain('name: 改名规则');

    fireEvent.click(screen.getByRole('button', { name: '表单' }));
    fireEvent.click(screen.getByRole('button', { name: 'YAML' }));

    const again = screen.getByLabelText('规则 YAML') as HTMLTextAreaElement;
    expect(again.value).toContain('customField: 保留我');
    expect(again.value).toContain('name: 改名规则');

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByText('改名规则')).toBeInTheDocument();
    const rule = bodies[0].rule as Record<string, unknown>;
    expect(rule.customField).toBe('保留我');
    expect(rule.nestedMeta).toEqual({ owner: 'qa' });
    expect(rule.name).toBe('改名规则');
  });

  it('saves edits made in the YAML view', async () => {
    let current: RuleView[] = [editableRule];
    const bodies: RuleSaveRequest[] = [];
    server.use(
      http.get('/api/rules', () => HttpResponse.json({ items: current })),
      http.post('/api/rules', async ({ request }) => {
        const body = (await request.json()) as RuleSaveRequest;
        bodies.push(body);
        const saved = {
          ...editableRule,
          ...(body.rule as Partial<RuleView>),
        } as RuleView;
        current = [saved];
        return HttpResponse.json({ ok: true, rule: saved });
      }),
    );
    renderWithProviders(<RulesPage />);

    await openEditDrawer();
    fireEvent.click(screen.getByRole('button', { name: 'YAML' }));
    const textarea = screen.getByLabelText('规则 YAML') as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: textarea.value.replace('name: 必须校验', 'name: 来自 YAML') },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByText('来自 YAML')).toBeInTheDocument();
    expect((bodies[0].rule as Record<string, unknown>).name).toBe('来自 YAML');
  });

  it('opens a new rule with user scope by default and creates it', async () => {
    let current: RuleView[] = [editableRule];
    const bodies: RuleSaveRequest[] = [];
    server.use(
      http.get('/api/rules', () => HttpResponse.json({ items: current })),
      http.post('/api/rules', async ({ request }) => {
        const body = (await request.json()) as RuleSaveRequest;
        bodies.push(body);
        const saved = {
          ...editableRule,
          ...(body.rule as Partial<RuleView>),
        } as RuleView;
        current = [...current, saved];
        return HttpResponse.json({ ok: true, rule: saved });
      }),
    );
    renderWithProviders(<RulesPage />);

    fireEvent.click(await screen.findByRole('button', { name: '新建规则' }));
    const dialog = screen.getByRole('dialog', { name: '新建规则' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByLabelText('规则 ID')).toHaveValue('');
    expect(screen.getByLabelText('范围')).toHaveValue('user');

    fireEvent.change(screen.getByLabelText('规则 ID'), {
      target: { value: 'R-NEW' },
    });
    fireEvent.change(screen.getByLabelText('名称'), {
      target: { value: '新规则' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByText('新规则')).toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    const rule = bodies[0].rule as Record<string, unknown>;
    expect(rule.id).toBe('R-NEW');
    expect(rule.scope).toBe('user');
  });
});
