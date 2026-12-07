import { createElement, Fragment } from 'react';
import type { ReactNode } from 'react';

const HEADING_CLASS = [
  'text-[20px] font-semibold tracking-[-0.01em]',
  'text-[17px] font-semibold',
  'text-[15px] font-semibold',
  'text-[14px] font-semibold',
  'text-[13px] font-semibold',
  'text-[13px] font-semibold',
];

const SEPARATOR_CELL = /^:?-{3,}:?$/;
const LINE_BREAK = /<br\s*\/?>/i;

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function splitRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let current = '';
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if (char === '\\' && trimmed[index + 1] === '|') {
      current += '|';
      index += 1;
      continue;
    }
    if (char === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function renderCell(cell: string): ReactNode {
  const parts = decodeEntities(cell).split(LINE_BREAK);
  if (parts.length === 1) {
    return parts[0];
  }
  return parts.map((part, index) => (
    <Fragment key={index}>
      {index > 0 ? <br /> : null}
      {part}
    </Fragment>
  ));
}

export function MarkdownPreview({ source }: { source: string }) {
  const nodes: ReactNode[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  let fence: string[] | null = null;
  let table: string[] | null = null;
  let key = 0;

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      nodes.push(
        <p key={key++} className="text-[13px] leading-relaxed">
          {paragraph.join(' ')}
        </p>,
      );
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list.length > 0) {
      nodes.push(
        <ul key={key++} className="list-disc pl-5 text-[13px] leading-relaxed">
          {list.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>,
      );
      list = [];
    }
  };
  const flushFence = () => {
    if (fence !== null) {
      nodes.push(
        <pre
          key={key++}
          className="overflow-x-auto rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)] p-3 font-mono text-[11.5px]"
        >
          <code>{fence.join('\n')}</code>
        </pre>,
      );
      fence = null;
    }
  };
  const flushTable = () => {
    if (table === null) {
      return;
    }
    const rows = table;
    table = null;
    const cells = rows.map(splitRow);
    const isTable =
      cells.length >= 2 &&
      cells[1].length > 0 &&
      cells[1].every((cell) => SEPARATOR_CELL.test(cell));
    if (!isTable) {
      for (const row of rows) {
        paragraph.push(row.trim());
      }
      return;
    }
    const header = cells[0];
    const body = cells.slice(2);
    nodes.push(
      <div key={key++} className="overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px]">
          <thead>
            <tr>
              {header.map((cell, index) => (
                <th
                  key={index}
                  className="border border-[var(--border)] px-2 py-1 text-left font-semibold"
                >
                  {renderCell(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {header.map((_, cellIndex) => (
                  <td
                    key={cellIndex}
                    className="border border-[var(--border)] px-2 py-1 align-top"
                  >
                    {renderCell(row[cellIndex] ?? '')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>,
    );
  };

  for (const line of source.split('\n')) {
    if (fence !== null) {
      if (line.trim().startsWith('```')) {
        flushFence();
      } else {
        fence.push(line);
      }
      continue;
    }
    if (line.trim().startsWith('```')) {
      flushParagraph();
      flushList();
      flushTable();
      fence = [];
      continue;
    }
    if (line.trim().startsWith('|')) {
      flushParagraph();
      flushList();
      if (table === null) {
        table = [];
      }
      table.push(line);
      continue;
    }
    flushTable();
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      const level = heading[1].length;
      nodes.push(
        createElement(
          `h${level}`,
          {
            key: key++,
            className: `${HEADING_CLASS[level - 1]} mb-1.5 mt-3 first:mt-0`,
          },
          heading[2],
        ),
      );
      continue;
    }
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      flushParagraph();
      list.push(bullet[1]);
      continue;
    }
    if (line.trim() === '') {
      flushParagraph();
      flushList();
      continue;
    }
    paragraph.push(line.trim());
  }
  flushFence();
  flushTable();
  flushParagraph();
  flushList();

  return <div className="flex flex-col gap-2">{nodes}</div>;
}
