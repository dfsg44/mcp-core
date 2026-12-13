import { useState } from 'react';
import { FilesTerminalView } from './FilesTerminalView';
import { DatabaseView } from './DatabaseView';
import { ServicesLogsView } from './ServicesLogsView';
import { CloudInstallerView } from './CloudInstallerView';
import type { AuthFetchFn } from '../App';
import type { AccountRecord, SecurityPosture, SystemMetrics } from '../types/mcp';

type SubTool = 'files' | 'database' | 'services' | 'cloud';

interface SystemToolsViewProps {
  metrics: SystemMetrics | null;
  activeAccount: AccountRecord | null;
  security: SecurityPosture | null;
  authFetch: AuthFetchFn;
}

const TOOL_TABS: Array<{ id: SubTool; label: string }> = [
  { id: 'files', label: 'الملفات' },
  { id: 'database', label: 'قاعدة البيانات' },
  { id: 'services', label: 'السجل والمؤشرات' },
  { id: 'cloud', label: 'التثبيت السحابي' },
];

export function SystemToolsView({ metrics, activeAccount, security, authFetch }: SystemToolsViewProps) {
  const [subTool, setSubTool] = useState<SubTool>('files');

  return (
    <div className="mx-auto max-w-[1200px] space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">أدوات النظام</h1>
          <p className="mt-1 text-xs text-slate-500">
            الوصول المباشر للملفات وقاعدة البيانات والسجلات عند الحاجة.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          {TOOL_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTool(tab.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                subTool === tab.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {subTool === 'files' && (
        <FilesTerminalView activeAccount={activeAccount} security={security} authFetch={authFetch} />
      )}
      {subTool === 'database' && (
        <DatabaseView activeAccount={activeAccount} security={security} authFetch={authFetch} />
      )}
      {subTool === 'services' && (
        <ServicesLogsView metrics={metrics} activeAccount={activeAccount} security={security} authFetch={authFetch} />
      )}
      {subTool === 'cloud' && (
        <CloudInstallerView activeAccount={activeAccount} security={security} authFetch={authFetch} />
      )}
    </div>
  );
}
