import { Lock } from 'lucide-react';
import type { AccountRecord, WorkspaceTab } from '../types/mcp';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  activeAccount: AccountRecord | null;
  onOpenAccountModal: () => void;
  showLockButton?: boolean;
  onLockSession?: () => void;
}

const NAV_ITEMS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'ai-brain', label: 'العقل الذكي' },
  { id: 'files-terminal', label: 'الملفات والطرفية' },
  { id: 'database', label: 'قواعد البيانات' },
  { id: 'services-logs', label: 'سجل الخدمات والتدقيق' },
  { id: 'cloud-install', label: 'التثبيت السحابي' },
];

export function TopBar({
  activeTab,
  onSelectTab,
  activeAccount,
  onOpenAccountModal,
  showLockButton,
  onLockSession,
}: TopBarProps) {
  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-6 px-4 py-3.5 sm:px-6">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            onSelectTab('ai-brain');
          }}
          className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          MCP Core Python
        </a>

        <nav
          aria-label="التنقل الرئيسي"
          className="hidden lg:flex items-center gap-6 text-sm font-medium"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  isActive
                    ? 'border-teal-700 text-teal-800 font-semibold'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          {showLockButton && onLockSession && (
            <button
              type="button"
              onClick={onLockSession}
              aria-label="قفل الجلسة ومسح الرمز"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Lock className="h-3.5 w-3.5" />
              قفل الجلسة
            </button>
          )}
          <button
            type="button"
            onClick={onOpenAccountModal}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            {activeAccount ? `الحساب: ${activeAccount.name}` : 'فتح حساب فوري'}
          </button>
        </div>
      </div>

      <nav
        aria-label="تنقل الشاشات الصغيرة"
        className="flex lg:hidden flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-slate-100 px-4 py-2 text-xs font-medium"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`py-1 whitespace-nowrap shrink-0 border-b-2 ${
                isActive
                  ? 'border-teal-700 text-teal-800 font-semibold'
                  : 'border-transparent text-slate-600'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
