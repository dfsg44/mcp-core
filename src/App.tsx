import { useCallback, useEffect, useState } from 'react';
import { TopBar } from './components/TopBar';
import { AuthGate } from './components/AuthGate';
import { AccountModal } from './components/AccountModal';
import { AiBrainView } from './components/AiBrainView';
import { FilesTerminalView } from './components/FilesTerminalView';
import { DatabaseView } from './components/DatabaseView';
import { ServicesLogsView } from './components/ServicesLogsView';
import { CloudInstallerView } from './components/CloudInstallerView';
import type { BuildMode, CapabilityId } from './lib/mcp-policy';
import type {
  AccountRecord,
  AiExecutionHistoryItem,
  JarvisDirective,
  JarvisMemoryItem,
  SecurityPosture,
  SystemMetrics,
  WorkspaceTab,
} from './types/mcp';

const ACTIVE_ACCOUNT_STORAGE_KEY = 'mcp_core_remembered_account_email';

export type AuthFetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('ai-brain');
  const [authRequired, setAuthRequired] = useState<boolean | null>(null);
  const [bootMode, setBootMode] = useState<BuildMode>('cloud');
  const [bearerToken, setBearerToken] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [security, setSecurity] = useState<SecurityPosture | null>(null);
  const [accounts, setAccounts] = useState<AccountRecord[]>([]);
  const [activeAccount, setActiveAccount] = useState<AccountRecord | null>(null);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [aiHistory, setAiHistory] = useState<AiExecutionHistoryItem[]>([]);
  const [directives, setDirectives] = useState<JarvisDirective[]>([]);
  const [memories, setMemories] = useState<JarvisMemoryItem[]>([]);

  const authFetch: AuthFetchFn = useCallback(
    async (input, init) => {
      const headers = new Headers(init?.headers);
      if (bearerToken) {
        headers.set('Authorization', `Bearer ${bearerToken}`);
      }
      const res = await fetch(input, { ...init, headers });
      if (res.status === 401 && authRequired) {
        setBearerToken(null);
        setAuthError('انتهت صلاحية الرمز أو تم رفض المصادقة (401). يرجى إعادة إدخال Bearer Token.');
      }
      return res;
    },
    [bearerToken, authRequired],
  );

  async function refreshMetrics(fetcher: AuthFetchFn = authFetch) {
    const res = await fetcher('/api/system/metrics');
    if (!res.ok) return;
    const data = await res.json();
    if (data.ok) {
      setMetrics(data.metrics);
    }
  }

  async function loadSecurityPosture(fetcher: AuthFetchFn = authFetch) {
    const res = await fetcher('/api/system/security');
    if (!res.ok) return;
    const data = await res.json();
    if (data.ok) {
      setSecurity(data.security);
    }
  }

  async function loadDirectives(fetcher: AuthFetchFn = authFetch) {
    const res = await fetcher('/api/ai/directives');
    if (!res.ok) return;
    const data = await res.json();
    if (data.ok) {
      setDirectives(data.directives);
    }
  }

  async function loadMemory(email: string, fetcher: AuthFetchFn = authFetch) {
    const res = await fetcher(`/api/ai/memory?accountEmail=${encodeURIComponent(email)}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.ok) {
      setMemories(data.facts || []);
    }
  }

  async function loadAccounts(fetcher: AuthFetchFn = authFetch) {
    const res = await fetcher('/api/accounts');
    if (!res.ok) return;
    const data = await res.json();
    if (!data.ok) return;
    const list: AccountRecord[] = data.accounts;
    setAccounts(list);

    const rememberedEmail = localStorage.getItem(ACTIVE_ACCOUNT_STORAGE_KEY);
    const match = list.find((a) => a.email === rememberedEmail) || list[0] || null;
    if (match) {
      setActiveAccount(match);
      localStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, match.email);
      void loadMemory(match.email, fetcher);
    }
  }

  async function hydrateWorkspace(fetcher: AuthFetchFn = authFetch) {
    await Promise.all([
      refreshMetrics(fetcher),
      loadSecurityPosture(fetcher),
      loadAccounts(fetcher),
      loadDirectives(fetcher),
    ]);
  }

  async function handleUnlockWithToken(token: string) {
    const testFetcher: AuthFetchFn = (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('Authorization', `Bearer ${token}`);
      return fetch(input, { ...init, headers });
    };
    const res = await testFetcher('/api/system/security');
    if (res.status === 401) {
      throw new Error('رمز الوصول غير صحيح أو مرفوض (401 Unauthorized).');
    }
    if (!res.ok) {
      throw new Error(`تعذر التحقق من الجلسة (HTTP ${res.status}).`);
    }
    const secData = await res.json();
    setAuthError(null);
    setBearerToken(token);
    if (secData.ok && secData.security) {
      setSecurity(secData.security);
    }
    await hydrateWorkspace(testFetcher);
  }

  function handleLockSession() {
    setBearerToken(null);
    setAccounts([]);
    setActiveAccount(null);
    setMemories([]);
    setAiHistory([]);
    setAuthError(null);
  }

  async function handleOpenAccount(input: { name: string; email: string }) {
    const res = await authFetch('/api/accounts/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const data = await res.json();
    if (!data.ok) {
      throw new Error(data.error || 'تعذر فتح الحساب');
    }
    const created: AccountRecord = data.account;
    setActiveAccount(created);
    localStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, created.email);
    await Promise.all([loadAccounts(), loadMemory(created.email)]);
  }

  async function handleApproveCapabilities(email: string, capabilities: CapabilityId[]) {
    const res = await authFetch('/api/accounts/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, capabilities, confirmApproval: true }),
    });
    const data = await res.json();
    if (!data.ok) {
      throw new Error(data.error || 'تعذر اعتماد الصلاحيات');
    }
    const updated: AccountRecord = data.account;
    if (activeAccount?.email === updated.email) {
      setActiveAccount(updated);
    }
    await loadAccounts();
  }

  async function handleRevokeCapabilities(email: string) {
    const res = await authFetch('/api/accounts/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await res.json();
    if (!data.ok) {
      throw new Error(data.error || 'تعذر سحب الصلاحيات');
    }
    const updated: AccountRecord = data.account;
    if (activeAccount?.email === updated.email) {
      setActiveAccount(updated);
    }
    await loadAccounts();
  }

  function handleSwitchAccount(account: AccountRecord) {
    setActiveAccount(account);
    localStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, account.email);
    void loadMemory(account.email);
  }

  async function handleSaveMemory(key: string, value: string) {
    const email = activeAccount?.email || 'admin@mcp-core.local';
    await authFetch('/api/ai/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountEmail: email,
        key,
        value,
      }),
    });
    await loadMemory(email);
  }

  async function handleExecuteAiPrompt(
    prompt: string,
    directiveId?: string,
  ): Promise<AiExecutionHistoryItem | undefined> {
    const id = `${Date.now()}`;
    const email = activeAccount?.email || 'admin@mcp-core.local';
    try {
      const res = await authFetch('/api/ai/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          accountEmail: email,
          accountName: activeAccount?.name,
          directiveId,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        const failedItem: AiExecutionHistoryItem = {
          id,
          prompt,
          reply: '',
          model: security?.geminiModels.primary || 'gemini-4-hydrogen',
          steps: [],
          createdAt: new Date().toISOString(),
          error: data.error || 'فشل تنفيذ الأمر عبر جارفِس',
        };
        setAiHistory((prev) => [failedItem, ...prev]);
        return failedItem;
      }
      const successItem: AiExecutionHistoryItem = {
        id,
        prompt,
        reply: data.reply,
        model: data.model,
        steps: data.steps || [],
        createdAt: new Date().toISOString(),
      };
      setAiHistory((prev) => [successItem, ...prev]);
      void refreshMetrics();
      void loadMemory(email);
      if (directiveId) void loadDirectives();
      return successItem;
    } catch (err) {
      const errItem: AiExecutionHistoryItem = {
        id,
        prompt,
        reply: '',
        model: security?.geminiModels.primary || 'gemini-4-hydrogen',
        steps: [],
        createdAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : 'تعذر الاتصال بالخادم',
      };
      setAiHistory((prev) => [errItem, ...prev]);
      return errItem;
    }
  }

  useEffect(() => {
    async function probeHealth() {
      try {
        const res = await fetch('/health');
        const data = await res.json();
        const mode: BuildMode = data.mode === 'local' || data.mode === 'public' ? data.mode : 'cloud';
        const needsAuth = Boolean(data.authRequired);
        setBootMode(mode);
        setAuthRequired(needsAuth);
        if (!needsAuth) {
          await hydrateWorkspace((input, init) => fetch(input, init));
        }
      } catch {
        setAuthRequired(true);
      }
    }
    void probeHealth();
  }, []);

  const isLocked = authRequired === null || (authRequired && !bearerToken);

  return (
    <div id="top" className="min-h-screen bg-slate-50 text-slate-900">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        activeAccount={activeAccount}
        onOpenAccountModal={() => setAccountModalOpen(true)}
        showLockButton={Boolean(authRequired && bearerToken)}
        onLockSession={handleLockSession}
      />

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
        {authRequired === null ? (
          <div className="mx-auto mt-12 max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-600">
            جارٍ فحص حالة بوابة MCP...
          </div>
        ) : isLocked ? (
          <AuthGate buildMode={bootMode} errorMessage={authError} onUnlock={handleUnlockWithToken} />
        ) : (
          <>
            {activeTab === 'ai-brain' && (
              <AiBrainView
                metrics={metrics}
                security={security}
                activeAccount={activeAccount}
                history={aiHistory}
                directives={directives}
                memories={memories}
                authFetch={authFetch}
                onExecutePrompt={handleExecuteAiPrompt}
                onRefreshMetrics={() => refreshMetrics()}
                onSaveMemory={handleSaveMemory}
              />
            )}
            {activeTab === 'files-terminal' && (
              <FilesTerminalView activeAccount={activeAccount} security={security} authFetch={authFetch} />
            )}
            {activeTab === 'database' && (
              <DatabaseView activeAccount={activeAccount} security={security} authFetch={authFetch} />
            )}
            {activeTab === 'services-logs' && (
              <ServicesLogsView metrics={metrics} activeAccount={activeAccount} security={security} authFetch={authFetch} />
            )}
            {activeTab === 'cloud-install' && (
              <CloudInstallerView activeAccount={activeAccount} security={security} authFetch={authFetch} />
            )}
          </>
        )}
      </main>

      {!isLocked && (
        <AccountModal
          isOpen={accountModalOpen}
          onClose={() => setAccountModalOpen(false)}
          accounts={accounts}
          activeAccount={activeAccount}
          security={security}
          onOpenAccount={handleOpenAccount}
          onApproveCapabilities={handleApproveCapabilities}
          onRevokeCapabilities={handleRevokeCapabilities}
          onSwitchAccount={handleSwitchAccount}
        />
      )}
    </div>
  );
}
