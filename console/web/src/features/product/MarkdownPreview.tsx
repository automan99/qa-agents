import { createElement } from 'react';
import type { ReactNode } from 'react';

const HEADING_CLASS = [
  'text-[20px] font-semibold tracking-[-0.01em]',
  'text-[17px] font-semibold',
  'text-[15px] font-semibold',
  'text-[14px] font-semibold',
  'text-[13px] font-semibold',
  'text-[13px] font-semibold',
];

export function MarkdownPreview({ source }: { source: string }) {
  const nodes: ReactNode[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  let fence: string[] | null = null;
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
      fence = [];
      continue;
    }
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
  flushParagraph();
  flushList();

  return <div className="flex flex-col gap-2">{nodes}</div>;
}
