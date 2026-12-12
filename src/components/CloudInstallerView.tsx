import { useEffect, useState } from 'react';
import { Activity, Check, Cloud, Copy, Download, Play, ShieldCheck, Square } from 'lucide-react';
import {
  generateCloudInstallScript,
  generateMcpClientConfig,
  type CloudDeployConfig,
  type CloudProviderTarget,
} from '../lib/cloud-generator';
import { hasAccountCapability } from '../lib/mcp-policy';
import type { AccountRecord, CloudDaemonStatus, SecurityPosture } from '../types/mcp';

const PROVIDERS: Array<{ id: CloudProviderTarget; label: string }> = [
  { id: 'docker', label: 'Docker السحابي المستقل' },
  { id: 'linux-systemd', label: 'خادم Linux / VPS (systemd)' },
  { id: 'cloud-run', label: 'Google Cloud Run' },
  { id: 'stdio-local', label: 'تشغيل محلي Stdio' },
];

import type { AuthFetchFn } from '../App';

interface CloudInstallerViewProps {
  activeAccount: AccountRecord | null;
  security: SecurityPosture | null;
  authFetch: AuthFetchFn;
}

export function CloudInstallerView({ activeAccount, security, authFetch }: CloudInstallerViewProps) {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8765';

  const [config, setConfig] = useState<CloudDeployConfig>({
    provider: 'docker',
    port: 8765,
    workspacePath: '/srv/workspace',
    serverName: 'mcp-core-jarvis',
    publicHost: origin,
    enableAuthToken: true,
  });
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [daemon, setDaemon] = useState<CloudDaemonStatus | null>(null);
  const [rpcTestResult, setRpcTestResult] = useState<string | null>(null);
  const [unauthStatus, setUnauthStatus] = useState<number | null>(null);
  const [daemonError, setDaemonError] = useState<string | null>(null);
  const [testingRpc, setTestingRpc] = useState(false);

  const accountEmail = activeAccount?.email || 'admin@mcp-core.local';
  const canControlDaemon =
    security?.buildMode !== 'public' && hasAccountCapability(activeAccount, 'services_admin');

  const installScript = generateCloudInstallScript(config);
  const clientConfig = generateMcpClientConfig(config);
  const oneLineCurl = `curl -fsSL -H "Authorization: Bearer \${MCP_CLOUD_TOKEN}" ${origin}/api/cloud/install.sh | bash`;

  async function refreshDaemon() {
    const res = await authFetch('/api/cloud/daemon');
    if (!res.ok) return;
    const data = await res.json();
    if (data.ok) setDaemon(data.daemon);
  }

  async function downloadBundle() {
    setDaemonError(null);
    const res = await authFetch('/api/cloud/bundle.zip');
    if (!res.ok) {
      setDaemonError('تعذر تنزيل الحزمة السحابية.');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mcp-core-python-cloud.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function handleDaemonAction(action: 'start' | 'stop' | 'test') {
    if (action === 'test') setTestingRpc(true);
    setDaemonError(null);
    try {
      const res = await authFetch('/api/cloud/daemon', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-account-email': accountEmail,
        },
        body: JSON.stringify({ action, accountEmail }),
      });
      const data = await res.json();
      if (!data.ok) {
        setDaemonError(data.error || 'تعذر تنفيذ الإجراء');
        return;
      }
      if (data.daemon) setDaemon(data.daemon);
      if (typeof data.unauthenticatedStatus === 'number') {
        setUnauthStatus(data.unauthenticatedStatus);
      }
      if (data.rpc) {
        setRpcTestResult(JSON.stringify(data.rpc, null, 2));
      }
      await refreshDaemon();
    } finally {
      setTestingRpc(false);
    }
  }

  async function copyText(key: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  useEffect(() => {
    void refreshDaemon();
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-balance text-2xl font-bold text-slate-900">
            نظام التثبيت السحابي الآمن وبوابة جارفِس المستقلة
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            جميع نقاط <code dir="ltr" className="font-mono">/mcp</code> و <code dir="ltr" className="font-mono">/sse</code> وكافة مسارات <code dir="ltr" className="font-mono">/api/*</code> محمية بمصادقة <code dir="ltr" className="font-mono">Authorization: Bearer $&#123;MCP_CLOUD_TOKEN&#125;</code> (عدا <code dir="ltr" className="font-mono">/health</code> المختصرة)، وتربط افتراضياً على <code dir="ltr" className="font-mono">127.0.0.1</code>.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void downloadBundle()}
          className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-teal-800 whitespace-nowrap shrink-0"
        >
          <Download className="h-4 w-4" />
          تحميل حزمة Python MCP السحابية (.zip)
        </button>
      </div>

      {/* Live Cloud Gateway & Standalone Python Daemon */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Activity className="h-4 w-4 text-teal-700" />
            بوابة السحابة الحية وخادم Python المستقل (HTTP / SSE + Bearer Auth)
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canControlDaemon}
              onClick={() => void handleDaemonAction(daemon?.running ? 'stop' : 'start')}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50 whitespace-nowrap ${
                daemon?.running
                  ? 'border-red-300 text-red-700 hover:bg-red-50'
                  : 'border-slate-300 text-slate-800 hover:bg-slate-50'
              }`}
            >
              {daemon?.running ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {daemon?.running ? 'إيقاف الخادم المستقل' : 'تشغيل الخادم المستقل'}
            </button>
            <button
              type="button"
              disabled={testingRpc || security?.buildMode === 'public'}
              onClick={() => void handleDaemonAction('test')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              {testingRpc ? 'جارٍ الاختبار...' : 'اختبار اتصال MCP السحابي الآن'}
            </button>
          </div>
        </div>

        {daemonError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800" role="alert">
            {daemonError}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-slate-500">حالة الخادم السحابي المستقل</div>
            <div className={`mt-1 font-semibold ${daemon?.running ? 'text-emerald-700' : 'text-slate-600'}`}>
              {daemon?.running ? `يعمل (PID ${daemon.pid} · Port ${daemon.port})` : 'متوقف'}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-slate-500">نقطة اتصال السحابة المباشرة</div>
            <div className="mt-1 truncate font-mono font-semibold text-slate-900" dir="ltr">
              {origin}/mcp · {origin}/sse
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-slate-500">حماية البروتوكول والـ API</div>
            <div className="mt-1 flex items-center gap-1 font-semibold text-emerald-700">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              Bearer Auth موحّد ({security?.buildMode || 'cloud'})
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="text-slate-500">الأدوات المكشوفة</div>
            <div className="mt-1 font-mono font-semibold text-slate-900 tabular-nums">
              {security?.buildMode === 'public'
                ? '9 أدوات قراءة فقط (Public)'
                : `${daemon?.health?.toolsCount ?? 15} أداة آمنة (بدون Shell / SQL)`}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-700">
              أمر التثبيت السحابي المباشر بسطر واحد (لأي خادم Linux أو سحابة)
            </span>
            <button
              type="button"
              onClick={() => void copyText('curl', oneLineCurl)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              {copiedKey === 'curl' ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedKey === 'curl' ? 'تم النسخ' : 'نسخ الأمر'}
            </button>
          </div>
          <pre dir="ltr" className="overflow-x-auto rounded-lg bg-slate-900 p-3 font-mono text-xs text-slate-100">
            {oneLineCurl}
          </pre>
        </div>

        {rpcTestResult && (
          <div className="space-y-2">
            {unauthStatus !== null && (
              <div className="text-xs font-semibold text-emerald-800">
                فحص المصادقة: رفض الطلب بدون Bearer Token بحالة HTTP {unauthStatus}، ونجح الطلب المصرّح به:
              </div>
            )}
            <pre dir="ltr" className="max-h-52 overflow-auto rounded-lg bg-slate-900 p-3 font-mono text-xs text-emerald-300">
              {rpcTestResult}
            </pre>
          </div>
        )}
      </section>

      {/* Cloud Target Configurator */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Cloud className="h-4 w-4 text-teal-700" />
            تخصيص حزمة النشر السحابي
          </div>
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setConfig((prev) => ({ ...prev, provider: p.id }))}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  config.provider === p.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="cloud-srv-name" className="block text-xs font-medium text-slate-700">
              اسم الخادم (Server ID)
            </label>
            <input
              id="cloud-srv-name"
              type="text"
              dir="ltr"
              value={config.serverName}
              onChange={(e) => setConfig((p) => ({ ...p, serverName: e.target.value }))}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="cloud-port" className="block text-xs font-medium text-slate-700">
              منفذ الاتصال (Port)
            </label>
            <input
              id="cloud-port"
              type="number"
              dir="ltr"
              value={config.port}
              onChange={(e) => setConfig((p) => ({ ...p, port: Number(e.target.value) || 8765 }))}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 tabular-nums focus:border-teal-700 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="cloud-workspace" className="block text-xs font-medium text-slate-700">
              مسار البيانات والملفات
            </label>
            <input
              id="cloud-workspace"
              type="text"
              dir="ltr"
              value={config.workspacePath}
              onChange={(e) => setConfig((p) => ({ ...p, workspacePath: e.target.value }))}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="cloud-host" className="block text-xs font-medium text-slate-700">
              الرابط السحابي العام (Endpoint)
            </label>
            <input
              id="cloud-host"
              type="text"
              dir="ltr"
              value={config.publicHost}
              onChange={(e) => setConfig((p) => ({ ...p, publicHost: e.target.value }))}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">أمر التثبيت السحابي المستقل</h2>
            <button
              type="button"
              onClick={() => void copyText('script', installScript)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              {copiedKey === 'script' ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedKey === 'script' ? 'تم النسخ' : 'نسخ السكربت'}
            </button>
          </div>
          <pre dir="ltr" className="overflow-x-auto rounded-lg bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100">
            {installScript}
          </pre>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">إعداد ربط عميل الذكاء الاصطناعي (mcp.json)</h2>
            <button
              type="button"
              onClick={() => void copyText('config', clientConfig)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              {copiedKey === 'config' ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedKey === 'config' ? 'تم النسخ' : 'نسخ الإعداد'}
            </button>
          </div>
          <pre dir="ltr" className="overflow-x-auto rounded-lg bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100">
            {clientConfig}
          </pre>
        </section>
      </div>
    </div>
  );
}
