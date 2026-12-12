import { useEffect, useState, type FormEvent } from 'react';
import { Database, Play, RefreshCw, ShieldAlert, Table2 } from 'lucide-react';
import { hasAccountCapability } from '../lib/mcp-policy';
import type { AccountRecord, DbQueryResult, DbTableInfo, SecurityPosture } from '../types/mcp';

import type { AuthFetchFn } from '../App';

interface DatabaseViewProps {
  activeAccount: AccountRecord | null;
  security: SecurityPosture | null;
  authFetch: AuthFetchFn;
}

export function DatabaseView({ activeAccount, security, authFetch }: DatabaseViewProps) {
  const [tables, setTables] = useState<DbTableInfo[]>([]);
  const [selectedTable, setSelectedTable] = useState<string>('accounts');
  const [sql, setSql] = useState<string>('SELECT id, name, email, status, approval_status, last_active_at FROM accounts ORDER BY last_active_at DESC;');
  const [result, setResult] = useState<DbQueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const accountEmail = activeAccount?.email || 'admin@mcp-core.local';
  const localSqlAllowed =
    Boolean(security?.localExecEnabled) && hasAccountCapability(activeAccount, 'db_write');

  async function loadTables() {
    try {
      const res = await authFetch('/api/db/tables', {
        headers: { 'x-account-email': accountEmail },
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      setTables(data.tables);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر جلب جداول قاعدة البيانات');
    }
  }

  async function previewSafeTable(tableName: string) {
    setRunning(true);
    setError(null);
    setSelectedTable(tableName);
    try {
      const res = await authFetch(`/api/db/preview?table=${encodeURIComponent(tableName)}&limit=50`, {
        headers: { 'x-account-email': accountEmail },
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      setResult(data.result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل معاينة الجدول');
    } finally {
      setRunning(false);
    }
  }

  async function runSqlQuery(statement: string) {
    setRunning(true);
    setError(null);
    try {
      const res = await authFetch('/api/db/query', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-account-email': accountEmail,
        },
        body: JSON.stringify({ sql: statement, accountEmail }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      setResult(data.result);
      await loadTables();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تنفيذ الاستعلام');
    } finally {
      setRunning(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!sql.trim() || running || !localSqlAllowed) return;
    void runSqlQuery(sql.trim());
  }

  useEffect(() => {
    void loadTables();
    void previewSafeTable('accounts');
  }, [accountEmail]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            قواعد البيانات المحلية (SQLite)
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            معاينة آمنة للقراءة فقط لجداول SQLite عبر القائمة البيضاء، مع قصر تنفيذ SQL الخام على البناء المحلي المصرّح به.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadTables()}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          تحديث الجداول
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <aside className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3 text-sm font-semibold text-slate-900">
            <Database className="h-4 w-4 text-teal-700" />
            جداول قاعدة البيانات (معاينة آمنة)
          </div>
          <div className="space-y-2">
            {tables.map((t) => (
              <div
                key={t.name}
                className={`rounded-lg border p-3 ${
                  selectedTable === t.name ? 'border-teal-700/40 bg-teal-50/40' : 'border-slate-200 bg-white'
                }`}
              >
                <button
                  type="button"
                  onClick={() => void previewSafeTable(t.name)}
                  className="flex w-full items-center justify-between text-right"
                >
                  <span className="flex items-center gap-2 font-mono text-xs font-semibold text-slate-900" dir="ltr">
                    <Table2 className="h-3.5 w-3.5 text-teal-700" />
                    {t.name}
                  </span>
                  <span className="text-xs text-slate-500 tabular-nums">{t.rowCount} سجل</span>
                </button>
                <div className="mt-2 flex flex-wrap gap-x-2 gap-y-1 text-[11px] font-mono text-slate-500" dir="ltr">
                  {t.columns.map((c) => (
                    <span key={c.name}>
                      {c.name}
                      {c.pk ? ' (PK)' : ''}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </aside>

        <section className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          {!security?.localExecEnabled ? (
            <div className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" />
              <div className="space-y-1">
                <div className="font-semibold text-slate-900">تنفيذ SQL الخام محذوف في البناء السحابي العام</div>
                <p>
                  اختر أي جدول من القائمة الجانبية لمعاينة صفوفه بأمان (<code dir="ltr" className="font-mono">db_preview_table</code>).
                  محرر SQL الخام متاح فقط في البناء المحلي عبر <code dir="ltr" className="font-mono">MCP_BUILD_MODE=local</code> و <code dir="ltr" className="font-mono">MCP_ENABLE_LOCAL_EXEC=true</code>.
                </p>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="sql-editor" className="text-sm font-semibold text-slate-900">
                  محرر استعلامات SQL (محلي فقط)
                </label>
                <button
                  type="submit"
                  disabled={running || !localSqlAllowed}
                  className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Play className="h-3.5 w-3.5" />
                  {running ? 'جارٍ التنفيذ...' : 'تنفيذ SQL'}
                </button>
              </div>
              <textarea
                id="sql-editor"
                dir="ltr"
                rows={4}
                disabled={!localSqlAllowed}
                value={sql}
                onChange={(e) => setSql(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-slate-900 p-3 font-mono text-xs text-slate-100 focus:border-teal-700 focus:outline-none"
              />
            </form>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-800" role="alert">
              {error}
            </div>
          )}

          {result && (
            <div className="space-y-2">
              <div className="text-xs text-slate-500 tabular-nums">
                {result.kind === 'query'
                  ? `معاينة الجدول (${result.table || selectedTable}) · عدد الصفوف: ${result.rowCount ?? result.rows.length}`
                  : `تم تنفيذ التعديل بنجاح · الصفوف المتأثرة: ${result.changes ?? 0}`}
              </div>

              {result.columns.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="min-w-full divide-y divide-slate-200 text-xs" dir="ltr">
                    <thead className="bg-slate-50">
                      <tr>
                        {result.columns.map((col) => (
                          <th
                            key={col}
                            className="px-3 py-2 text-left font-mono font-semibold text-slate-700 whitespace-nowrap"
                          >
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {result.rows.map((row, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          {result.columns.map((col) => (
                            <td
                              key={col}
                              className="max-w-xs truncate px-3 py-2 font-mono text-slate-700 tabular-nums"
                            >
                              {row[col] === null || row[col] === undefined ? 'NULL' : String(row[col])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
