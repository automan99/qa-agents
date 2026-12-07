import type { ReactNode } from 'react';

type DataRecord = Record<string, unknown>;

function isPlainObject(value: unknown): value is DataRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function dataValue(value: unknown): ReactNode {
  if (value === null || value === undefined) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  if (typeof value === 'object') {
    return (
      <pre className="whitespace-pre-wrap break-words font-mono text-[11.5px]">
        {JSON.stringify(value, null, 2)}
      </pre>
    );
  }
  return String(value);
}

function dataColumns(rows: DataRecord[]): string[] {
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!columns.includes(key)) columns.push(key);
    }
  }
  return columns;
}

function TestDataTable({ rows }: { rows: DataRecord[] }) {
  const columns = dataColumns(rows);
  return (
    <div className="overflow-x-auto rounded-[10px] border border-[var(--border)]">
      <table className="w-full text-[12.5px]">
        <thead className="bg-[var(--surface-2)] text-left text-[11px] text-[var(--text-muted)]">
          <tr>
            <th className="w-10 px-3 py-2 font-medium">#</th>
            {columns.map((column) => (
              <th key={column} className="px-3 py-2 font-mono font-medium">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={index}
              className="border-t border-[var(--border)] align-top"
            >
              <td className="px-3 py-2 text-[var(--text-faint)]">
                {index + 1}
              </td>
              {columns.map((column) => (
                <td key={column} className="px-3 py-2">
                  {dataValue(row[column])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface TestDataViewProps {
  values: unknown[];
}

/**
 * 以人类可读的方式展示用例测试数据：
 * 纯对象数据集用表格；嵌套/混合数据退回带标签的分块。
 */
export function TestDataView({ values }: TestDataViewProps) {
  if (values.length === 0) {
    return <span className="text-[var(--text-muted)]">—</span>;
  }
  if (values.every(isPlainObject)) {
    return <TestDataTable rows={values} />;
  }
  return (
    <div className="space-y-2">
      {values.map((value, index) => (
        <div
          key={index}
          className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)] p-2.5"
        >
          <p className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">
            数据集 {index + 1}
          </p>
          {isPlainObject(value) ? (
            <dl className="grid gap-x-3 gap-y-1 text-[12.5px] sm:grid-cols-[minmax(0,10rem)_1fr]">
              {Object.entries(value).map(([key, entry]) => (
                <div key={key} className="contents">
                  <dt className="font-mono text-[11px] text-[var(--text-muted)]">
                    {key}
                  </dt>
                  <dd className="break-words">{dataValue(entry)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <pre className="whitespace-pre-wrap break-words font-mono text-[11.5px]">
              {JSON.stringify(value, null, 2)}
            </pre>
          )}
        </div>
      ))}
    </div>
  );
}
