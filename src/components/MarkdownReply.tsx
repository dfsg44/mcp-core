import { Fragment, type ReactNode } from 'react';

function renderInline(text: string): ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={i}
          dir="ltr"
          className="mx-0.5 break-all rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[12px] text-slate-900"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={i} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function splitTableRow(rowLine: string): string[] {
  return rowLine
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isSeparatorRow(rowLine: string): boolean {
  const cells = splitTableRow(rowLine);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function MarkdownReply({ content }: { content: string }) {
  const lines = content.split('\n');
  const blocks: ReactNode[] = [];
  let listItems: string[] = [];
  let tableRows: string[] = [];
  let codeLines: string[] | null = null;

  function flushList(keyPrefix: string) {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={`${keyPrefix}-list`} className="list-disc space-y-1.5 ps-5 text-sm text-slate-800">
        {listItems.map((item, idx) => (
          <li key={idx} className="leading-relaxed">
            {renderInline(item)}
          </li>
        ))}
      </ul>,
    );
    listItems = [];
  }

  function flushTable(keyPrefix: string) {
    if (tableRows.length === 0) return;
    const headerCells = splitTableRow(tableRows[0]);
    const bodyStart = tableRows.length > 1 && isSeparatorRow(tableRows[1]) ? 2 : 1;
    const bodyRows = tableRows.slice(bodyStart).map(splitTableRow);

    blocks.push(
      <div key={`${keyPrefix}-table`} className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="min-w-full divide-y divide-slate-200 text-xs">
          <thead className="bg-slate-50">
            <tr>
              {headerCells.map((cell, i) => (
                <th key={i} className="px-3 py-2 text-right font-semibold text-slate-700 whitespace-nowrap">
                  {renderInline(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {bodyRows.map((cells, rIdx) => (
              <tr key={rIdx} className="hover:bg-slate-50">
                {cells.map((cell, cIdx) => (
                  <td key={cIdx} className="px-3 py-2 text-slate-800">
                    {renderInline(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>,
    );
    tableRows = [];
  }

  lines.forEach((line, idx) => {
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      flushList(`b-${idx}`);
      flushTable(`bt-${idx}`);
      if (codeLines === null) {
        codeLines = [];
      } else {
        blocks.push(
          <pre
            key={`code-${idx}`}
            dir="ltr"
            className="overflow-x-auto rounded-lg bg-slate-900 p-3 font-mono text-xs text-slate-100"
          >
            {codeLines.join('\n')}
          </pre>,
        );
        codeLines = null;
      }
      return;
    }

    if (codeLines !== null) {
      codeLines.push(line);
      return;
    }

    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      flushList(`t-${idx}`);
      tableRows.push(trimmed);
      return;
    }
    flushTable(`ft-${idx}`);

    if (trimmed === '---' || trimmed === '***') {
      flushList(`hr-${idx}`);
      blocks.push(<hr key={`hr-${idx}`} className="border-slate-100" />);
      return;
    }

    if (trimmed.startsWith('### ') || trimmed.startsWith('## ') || trimmed.startsWith('# ')) {
      flushList(`h-${idx}`);
      const cleanHeading = trimmed.replace(/^#{1,3}\s+/, '');
      blocks.push(
        <h4 key={`h4-${idx}`} className="pt-2 text-sm font-bold text-slate-900">
          {renderInline(cleanHeading)}
        </h4>,
      );
      return;
    }

    if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      listItems.push(trimmed.replace(/^([-*]|\d+\.)\s+/, ''));
      return;
    }

    flushList(`p-${idx}`);
    if (trimmed.length > 0) {
      blocks.push(
        <p key={`p-${idx}`} className="text-sm leading-relaxed text-slate-800">
          {renderInline(trimmed)}
        </p>,
      );
    }
  });

  flushList('end');
  flushTable('end-t');

  return <div className="min-w-0 space-y-2.5">{blocks}</div>;
}
