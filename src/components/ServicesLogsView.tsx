import { useEffect, useState } from 'react';
import { Activity, Cpu, Info, Play, RefreshCw, RotateCw, ScrollText, Square } from 'lucide-react';
import { hasAccountCapability } from '../lib/mcp-policy';
import type { AuthFetchFn } from '../App';
import type { AccountRecord, AuditLogRecord, SecurityPosture, ServiceRecord, SystemMetrics } from '../types/mcp';

interface ServicesLogsViewProps {
  metrics: SystemMetrics | null;
  activeAccount: AccountRecord | null;
  security: SecurityPosture | null;
  authFetch: AuthFetchFn;
}

export function ServicesLogsView({ metrics, activeAccount, security, authFetch }: ServicesLogsViewProps) {
  const [services, setServices] = useState<ServiceRecord[]>([]);
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [levelFilter, setLevelFilter] = useState<'ALL' | 'INFO' | 'WARN' | 'ERROR'>('ALL');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const accountEmail = activeAccount?.email || 'admin@mcp-core.local';
  const canEditRegistry =
    security?.buildMode !== 'public' && hasAccountCapability(activeAccount, 'services_admin');

  async function loadAll() {
    const [svcRes, logsRes] = await Promise.all([
      authFetch('/api/services', { headers: { 'x-account-email': accountEmail } }).then((r) => r.json()),
      authFetch('/api/logs?limit=60', { headers: { 'x-account-email': accountEmail } }).then((r) => r.json()),
    ]);
    if (svcRes.ok) setServices(svcRes.services);
    if (logsRes.ok) setLogs(logsRes.logs);
  }

  async function updateServiceRegistry(serviceId: string, action: 'start' | 'stop' | 'restart') {
    setBusyId(serviceId);
    setNotice(null);
    try {
      const res = await authFetch('/api/services/registry', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-account-email': accountEmail,
        },
        body: JSON.stringify({ serviceId, action, accountEmail }),
      });
      const data = await res.json();
      if (!data.ok) {
        setNotice(data.error || 'تعذر تحديث صف سجل الخدمة');
        return;
      }
      setNotice(`تم تحديث صف (${serviceId}) في سجل SQLite فقط (تحديث سجلي — لا يدير خدمة نظام فعلية).`);
      await loadAll();
    } finally {
      setBusyId(null);
    }
  }

  useEffect(() => {
    void loadAll();
  }, [accountEmail]);

  const filteredLogs = logs.filter((log) => {
    if (levelFilter !== 'ALL' && log.level !== levelFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        log.action.toLowerCase().includes(q) ||
        log.detail.toLowerCase().includes(q) ||
        log.source.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            سجل الخدمات المرجعي (SQLite Registry) وسجلات التدقيق
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            جدول <code dir="ltr" className="font-mono">services</code> هو سجل وصفي في قاعدة البيانات فقط (<code dir="ltr" className="font-mono">service_registry_update</code>) ولا يمثّل إدارة حقيقية لخدمات نظام التشغيل.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          تحديث السجل والتدقيق
        </button>
      </div>

      {metrics && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3 text-sm font-semibold text-slate-900">
            <Cpu className="h-4 w-4 text-teal-700" />
            مواصفات وموارد جهاز الحاسوب
          </div>
          <div className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-5">
            <div>
              <div className="text-slate-500">المضيف</div>
              <div className="mt-1 font-mono font-semibold text-slate-900" dir="ltr">{metrics.hostname}</div>
            </div>
            <div>
              <div className="text-slate-500">نظام التشغيل</div>
              <div className="mt-1 font-mono font-semibold text-slate-900" dir="ltr">{metrics.os} ({metrics.arch})</div>
            </div>
            <div>
              <div className="text-slate-500">متوسط الحمل</div>
              <div className="mt-1 font-mono font-semibold text-slate-900 tabular-nums" dir="ltr">{metrics.loadAvg.join(' / ')}</div>
            </div>
            <div>
              <div className="text-slate-500">زمن التشغيل</div>
              <div className="mt-1 font-mono font-semibold text-slate-900 tabular-nums" dir="ltr">{metrics.uptimeSeconds}s</div>
            </div>
            <div>
              <div className="text-slate-500">مسار العمل</div>
              <div className="mt-1 truncate font-mono font-semibold text-slate-900" dir="ltr">{metrics.workspaceRoot}</div>
            </div>
          </div>
        </section>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Activity className="h-4 w-4 text-teal-700" />
            سجل حالة الخدمات في SQLite (Database Registry Only)
          </div>
          {!canEditRegistry && (
            <span className="text-xs text-amber-800">يتطلب تعديل السجل اعتماد صلاحية services_admin</span>
          )}
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
          <Info className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          <span>
            تنبيه: تعديل هذه الصفوف يحدّث بيانات قاعدة SQLite فقط ولا يُشغّل أو يُوقف عمليات نظام التشغيل الفعلية.
          </span>
        </div>

        {notice && (
          <div className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-900" role="status">
            {notice}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2.5 text-right font-semibold">معرّف السجل</th>
                <th className="px-3 py-2.5 text-right font-semibold">القيمة في السجل (SQLite)</th>
                <th className="px-3 py-2.5 text-left font-semibold">المنفذ</th>
                <th className="px-3 py-2.5 text-left font-semibold">الأمر المرجعي</th>
                <th className="px-3 py-2.5 text-right font-semibold">تعديل صف السجل</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {services.map((svc) => {
                const isRunning = svc.status === 'running';
                return (
                  <tr key={svc.id} className="hover:bg-slate-50">
                    <td className="px-3 py-3">
                      <div className="font-semibold text-slate-900">{svc.display_name}</div>
                      <div className="font-mono text-[11px] text-slate-500" dir="ltr">{svc.id}</div>
                    </td>
                    <td className="px-3 py-3 font-medium">
                      <span className={isRunning ? 'text-emerald-700' : 'text-slate-500'}>
                        {isRunning ? 'سجل: نشط' : 'سجل: متوقف'}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-left font-mono text-slate-700 tabular-nums" dir="ltr">
                      {svc.port ?? 'stdio'}
                    </td>
                    <td className="px-3 py-3 text-left font-mono text-[11px] text-slate-600" dir="ltr">
                      {svc.command}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!canEditRegistry || busyId === svc.id || isRunning}
                          onClick={() => void updateServiceRegistry(svc.id, 'start')}
                          aria-label={`تحديد كنشط في السجل ${svc.display_name}`}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap"
                        >
                          <Play className="h-3 w-3" />
                          سجل: نشط
                        </button>
                        <button
                          type="button"
                          disabled={!canEditRegistry || busyId === svc.id}
                          onClick={() => void updateServiceRegistry(svc.id, 'restart')}
                          aria-label={`تحديث سجل ${svc.display_name}`}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap"
                        >
                          <RotateCw className="h-3 w-3" />
                          تحديث
                        </button>
                        <button
                          type="button"
                          disabled={!canEditRegistry || busyId === svc.id || !isRunning}
                          onClick={() => void updateServiceRegistry(svc.id, 'stop')}
                          aria-label={`تحديد كمتوقف في السجل ${svc.display_name}`}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50 disabled:opacity-40 whitespace-nowrap"
                        >
                          <Square className="h-3 w-3" />
                          سجل: متوقف
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <ScrollText className="h-4 w-4 text-teal-700" />
            سجلات النظام والتدقيق
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(['ALL', 'INFO', 'WARN', 'ERROR'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLevelFilter(lvl)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    levelFilter === lvl ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {lvl === 'ALL' ? 'الكل' : lvl}
                </button>
              ))}
            </div>
            <label htmlFor="log-search" className="sr-only">
              بحث في السجلات
            </label>
            <input
              id="log-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث في السجلات..."
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </div>
        </div>

        <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
          {filteredLogs.length === 0 ? (
            <div className="p-4 text-xs text-slate-500">لا توجد سجلات مطابقة للبحث الحالي.</div>
          ) : (
            filteredLogs.map((log) => (
              <div key={log.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs">
                <div className="space-y-0.5">
                  <div className="font-medium text-slate-900">{log.detail}</div>
                  <div className="font-mono text-[11px] text-slate-500" dir="ltr">
                    {log.level} · {log.source} · {log.action} · {log.account_email}
                  </div>
                </div>
                <div className="font-mono text-[11px] text-slate-400 tabular-nums" dir="ltr">
                  {new Date(log.timestamp).toLocaleTimeString('en-GB')}
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
