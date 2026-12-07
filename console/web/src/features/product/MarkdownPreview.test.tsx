import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test/render';
import { MarkdownPreview } from './MarkdownPreview';

describe('MarkdownPreview', () => {
  it('renders GFM table headers and cells', () => {
    renderWithProviders(
      <MarkdownPreview
        source={'| ID | 值 |\n|---|---|\n| A | a\\|b |\n| B | x<br>y |\n'}
      />,
    );
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'ID' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'a|b' })).toBeInTheDocument();
    const cell = screen.getByRole('cell', { name: /x\s*y/ });
    expect(cell.querySelector('br')).not.toBeNull();
  });

  it('renders decoded entities as text without creating markup', () => {
    const { container } = renderWithProviders(
      <MarkdownPreview
        source={
          '| A | B |\n|---|---|\n| c | &lt;script&gt;alert(1)&lt;/script&gt; |\n'
        }
      />,
    );
    expect(
      screen.getByRole('cell', { name: '<script>alert(1)</script>' }),
    ).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
  });

  it('preserves heading, bullet, fence, and paragraph rendering', () => {
    const { container } = renderWithProviders(
      <MarkdownPreview
        source={'## 标题\n\n- 一\n- 二\n\n段落\n\n```\ncode\n```\n'}
      />,
    );
    expect(screen.getByRole('heading', { name: '标题', level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('list')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('段落')).toBeInTheDocument();
    expect(container.querySelector('pre code')?.textContent).toBe('code');
  });
});
