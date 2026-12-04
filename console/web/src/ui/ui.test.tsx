import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { server } from '../test/msw';
import { apiGet } from '../api/client';
import { renderWithProviders } from '../test/render';
import { Badge } from './Badge';
import { Button } from './Button';
import { Card } from './Card';
import { DataTable } from './DataTable';
import { Drawer } from './Drawer';
import { ErrorState } from './ErrorState';
import { PageHeader } from './PageHeader';
import { Section } from './Section';
import { Spinner } from './Spinner';
import { Tabs } from './Tabs';
import { Toggle } from './Toggle';

describe('Button', () => {
  it('fires onClick', () => {
    const onClick = vi.fn();
    renderWithProviders(<Button onClick={onClick}>保存</Button>);

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('Tabs', () => {
  it('marks the active tab and calls onChange', () => {
    const onChange = vi.fn();
    renderWithProviders(
      <Tabs
        tabs={[
          { id: 'a', label: '甲' },
          { id: 'b', label: '乙' },
        ]}
        value="a"
        onChange={onChange}
      />,
    );

    expect(screen.getByRole('tab', { name: '甲' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.click(screen.getByRole('tab', { name: '乙' }));
    expect(onChange).toHaveBeenCalledWith('b');
  });
});

interface Row {
  id: string;
  name: string;
  status: string;
}

const columns = [
  { key: 'name', header: '名称' },
  {
    key: 'status',
    header: '状态',
    render: (row: Row) => <strong>{row.status}</strong>,
  },
];

describe('DataTable', () => {
  it('renders header cells and rows', () => {
    renderWithProviders(
      <DataTable<Row>
        columns={columns}
        rows={[{ id: '1', name: '甲', status: '通过' }]}
        getKey={(row) => row.id}
      />,
    );

    expect(screen.getByRole('columnheader', { name: '状态' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '甲' })).toBeInTheDocument();
    expect(screen.getByText('通过')).toBeInTheDocument();
  });

  it('renders the empty state when there are no rows', () => {
    renderWithProviders(
      <DataTable<Row>
        columns={columns}
        rows={[]}
        getKey={(row) => row.id}
        empty={<span>暂无数据</span>}
      />,
    );

    expect(screen.getByText('暂无数据')).toBeInTheDocument();
  });
});

describe('Drawer', () => {
  it('closes via Escape and the backdrop', () => {
    const onClose = vi.fn();
    renderWithProviders(
      <Drawer open onClose={onClose} title="代理详情">
        <p>内容</p>
      </Drawer>,
    );

    expect(screen.getByRole('dialog', { name: '代理详情' })).toHaveTextContent(
      '内容',
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '关闭抽屉' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('renders nothing when closed', () => {
    renderWithProviders(
      <Drawer open={false} onClose={() => {}} title="代理详情">
        <p>内容</p>
      </Drawer>,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('Toggle', () => {
  it('does not fire when disabled', () => {
    const onChange = vi.fn();
    renderWithProviders(
      <Toggle
        checked={false}
        onChange={onChange}
        disabled
        label="启用规则"
      />,
    );

    const toggle = screen.getByRole('switch', { name: '启用规则' });
    expect(toggle).toBeDisabled();
    fireEvent.click(toggle);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports the next value when enabled', () => {
    const onChange = vi.fn();
    renderWithProviders(
      <Toggle checked={false} onChange={onChange} label="启用规则" />,
    );

    fireEvent.click(screen.getByRole('switch', { name: '启用规则' }));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe('supporting primitives', () => {
  it('renders badges, cards, errors, spinners, headers, and sections', () => {
    const retry = vi.fn();
    renderWithProviders(
      <>
        <Badge tone="success">通过</Badge>
        <Card title="概要" actions={<Button size="sm">刷新</Button>}>
          <p>卡片内容</p>
        </Card>
        <ErrorState message="加载失败" retry={retry} />
        <Spinner />
        <PageHeader title="代理目录" description="查看全部代理" />
        <Section title="分组">
          <p>分组内容</p>
        </Section>
      </>,
    );

    expect(screen.getByText('通过')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '概要' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status', { name: '加载中' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '代理目录' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '分组' })).toBeInTheDocument();
  });
});

describe('renderWithProviders', () => {
  it('renders a query-backed component at the requested route', async () => {
    server.use(
      http.get('/api/probe', () => HttpResponse.json({ value: 'ok' })),
    );

    function Probe() {
      const location = useLocation();
      const { data } = useQuery({
        queryKey: ['probe'],
        queryFn: () => apiGet<{ value: string }>('/api/probe'),
      });
      return (
        <span>
          route:{location.pathname} value:{data?.value ?? 'loading'}
        </span>
      );
    }

    renderWithProviders(<Probe />, { route: '/probe' });

    expect(
      await screen.findByText('route:/probe value:ok'),
    ).toBeInTheDocument();
  });
});
