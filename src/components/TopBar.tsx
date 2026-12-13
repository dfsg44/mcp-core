import { Lock } from 'lucide-react';
import type { AccountRecord, WorkspaceTab } from '../types/mcp';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  activeAccount: AccountRecord | null;
  pendingApprovalsCount: number;
  onOpenAccountModal: () => void;
  showLockButton?: boolean;
  onLockSession?: () => void;
}

export function TopBar({
  activeTab,
  onSelectTab,
  activeAccount,
  pendingApprovalsCount,
  onOpenAccountModal,
  showLockButton,
  onLockSession,
}: TopBarProps) {
  const navItems: Array<{ id: WorkspaceTab; label: string }> = [
    { id: 'assistant', label: 'المساعد' },
    {
      id: 'missions',
      label: pendingApprovalsCount > 0 ? `المهام والموافقات (${pendingApprovalsCount})` : 'المهام والذاكرة',
    },
    { id: 'tools', label: 'أدوات النظام' },
  ];

  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-8 px-4 py-3.5 sm:px-6">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            onSelectTab('assistant');
          }}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          جارفِس
        </a>

        <nav aria-label="التنقل الرئيسي" className="flex items-center gap-6 text-sm font-medium">
          {navItems.map((item) => {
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
              aria-label="قفل الجلسة"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Lock className="h-3.5 w-3.5" />
              قفل
            </button>
          )}
          <button
            type="button"
            onClick={onOpenAccountModal}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            {activeAccount ? activeAccount.name : 'الحساب'}
          </button>
        </div>
      </div>
    </header>
  );
}
