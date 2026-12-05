import { copyText } from './copy';

export interface HighlightToken {
  text: string;
  kind: 'plain' | 'comment' | 'string' | 'keyword';
}

const PYTHON_KEYWORDS = new Set([
  'def',
  'class',
  'return',
  'import',
  'from',
  'assert',
  'if',
  'elif',
  'else',
  'for',
  'while',
  'in',
  'not',
  'and',
  'or',
  'is',
  'None',
  'True',
  'False',
  'with',
  'as',
  'try',
  'except',
  'finally',
  'raise',
  'pass',
  'lambda',
  'yield',
  'async',
  'await',
]);

const TOKEN_CLASS: Record<HighlightToken['kind'], string> = {
  plain: '',
  comment: 'text-[var(--text-faint)] italic',
  string: 'text-[var(--success)]',
  keyword: 'font-medium text-[var(--accent-ink)]',
};

export function tokenizePythonLine(line: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let plain = '';
  let index = 0;
  const flush = () => {
    if (plain !== '') {
      tokens.push({ text: plain, kind: 'plain' });
      plain = '';
    }
  };

  while (index < line.length) {
    const char = line[index];
    if (char === '#') {
      flush();
      tokens.push({ text: line.slice(index), kind: 'comment' });
      return tokens;
    }
    if (char === "'" || char === '"') {
      flush();
      const quote = char;
      let end = index + 1;
      while (end < line.length) {
        if (line[end] === '\\') {
          end += 2;
          continue;
        }
        if (line[end] === quote) {
          end += 1;
          break;
        }
        end += 1;
      }
      tokens.push({ text: line.slice(index, end), kind: 'string' });
      index = end;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      let end = index + 1;
      while (end < line.length && /[A-Za-z0-9_]/.test(line[end])) {
        end += 1;
      }
      const word = line.slice(index, end);
      if (PYTHON_KEYWORDS.has(word)) {
        flush();
        tokens.push({ text: word, kind: 'keyword' });
      } else {
        plain += word;
      }
      index = end;
      continue;
    }
    plain += char;
    index += 1;
  }
  flush();
  return tokens;
}

export interface CodeBlockProps {
  code: string;
  startLine?: number;
  language?: 'python' | 'yaml' | 'text';
}

export function CodeBlock({
  code,
  startLine = 1,
  language = 'text',
}: CodeBlockProps) {
  const lines = code.split('\n');
  return (
    <div className="relative overflow-hidden rounded-[12px] border border-[var(--border)] bg-[var(--surface-2)]">
      <button
        type="button"
        onClick={() => {
          void copyText(code);
        }}
        className="absolute right-2 top-2 z-10 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text)]"
      >
        复制
      </button>
      <pre className="overflow-x-auto p-3 pr-16 font-mono text-[11.5px] leading-5">
        <code>
          {lines.map((line, index) => (
            <span key={index} className="flex">
              <span
                aria-hidden="true"
                className="mr-3 w-8 shrink-0 select-none text-right text-[var(--text-faint)]"
              >
                {startLine + index}
              </span>
              <span className="whitespace-pre">
                {language === 'python'
                  ? tokenizePythonLine(line).map((token, tokenIndex) => (
                      <span key={tokenIndex} className={TOKEN_CLASS[token.kind]}>
                        {token.text}
                      </span>
                    ))
                  : line === ''
                    ? ' '
                    : line}
              </span>
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
