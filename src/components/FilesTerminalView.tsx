import { useEffect, useState, type FormEvent } from 'react';
import {
  FileCode2,
  Folder,
  Lock,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  Terminal as TerminalIcon,
  Trash2,
} from 'lucide-react';
import { classifyTerminalCommand, hasAccountCapability } from '../lib/mcp-policy';
import type { AccountRecord, FileEntry, SecurityPosture } from '../types/mcp';

interface TerminalLog {
  id: string;
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
}

import type { AuthFetchFn } from '../App';

interface FilesTerminalViewProps {
  activeAccount: AccountRecord | null;
  security: SecurityPosture | null;
  authFetch: AuthFetchFn;
}

export function FilesTerminalView({ activeAccount, security, authFetch }: FilesTerminalViewProps) {
  const [currentDir, setCurrentDir] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('mcp_server/server.py');
  const [fileContent, setFileContent] = useState('');
  const [newFilePath, setNewFilePath] = useState('');
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [fileFeedback, setFileFeedback] = useState<string | null>(null);

  const [command, setCommand] = useState('python3 mcp_server/server.py --check');
  const [runningCmd, setRunningCmd] = useState(false);
  const [terminalLogs, setTerminalLogs] = useState<TerminalLog[]>([]);

  const accountEmail = activeAccount?.email || 'admin@mcp-core.local';
  const canWriteFiles =
    security?.buildMode !== 'public' && hasAccountCapability(activeAccount, 'files_write');
  const localTerminalAvailable =
    Boolean(security?.localExecEnabled) && hasAccountCapability(activeAccount, 'terminal_exec');

  async function loadDir(dirPath: string) {
    setLoadingFiles(true);
    setFileFeedback(null);
    try {
      const res = await authFetch(`/api/files?path=${encodeURIComponent(dirPath)}`, {
        headers: { 'x-account-email': accountEmail },
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      setEntries(data.entries);
      setCurrentDir(dirPath);
    } catch (err) {
      setFileFeedback(err instanceof Error ? err.message : 'تعذر قراءة المجلد');
    } finally {
      setLoadingFiles(false);
    }
  }

  async function openFile(filePath: string) {
    setFileFeedback(null);
    try {
      const res = await authFetch(`/api/files/read?path=${encodeURIComponent(filePath)}`, {
        headers: { 'x-account-email': accountEmail },
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      setSelectedPath(filePath);
      setFileContent(data.file.content);
    } catch (err) {
      setFileFeedback(err instanceof Error ? err.message : 'تعذر فتح الملف');
    }
  }

  async function saveCurrentFile() {
    if (!selectedPath) return;
    setSavingFile(true);
    setFileFeedback(null);
    try {
      const res = await authFetch('/api/files/write', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-account-email': accountEmail,
        },
        body: JSON.stringify({ path: selectedPath, content: fileContent, accountEmail }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      setFileFeedback(`تم حفظ ${selectedPath} بنجاح`);
      await loadDir(currentDir);
    } catch (err) {
      setFileFeedback(err instanceof Error ? err.message : 'فشل الحفظ');
    } finally {
      setSavingFile(false);
    }
  }

  async function createFile(e: FormEvent) {
    e.preventDefault();
    if (!newFilePath.trim()) return;
    const target = newFilePath.trim();
    setFileFeedback(null);
    try {
      const res = await authFetch('/api/files/write', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-account-email': accountEmail,
        },
        body: JSON.stringify({
          path: target,
          content: '# ملف جديد تم إنشاؤه عبر MCP Core\n',
          accountEmail,
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      setNewFilePath('');
      await loadDir(currentDir);
      await openFile(target);
    } catch (err) {
      setFileFeedback(err instanceof Error ? err.message : 'تعذر إنشاء الملف');
    }
  }

  async function deleteFile(targetPath: string) {
    setFileFeedback(null);
    try {
      const res = await authFetch(`/api/files?path=${encodeURIComponent(targetPath)}`, {
        method: 'DELETE',
        headers: { 'x-account-email': accountEmail },
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      if (selectedPath === targetPath) {
        setSelectedPath('');
        setFileContent('');
      }
      setFileFeedback(`تم حذف ${targetPath}`);
      await loadDir(currentDir);
    } catch (err) {
      setFileFeedback(err instanceof Error ? err.message : 'تعذر الحذف');
    }
  }

  async function runCommand(e?: FormEvent, overrideCmd?: string) {
    if (e) e.preventDefault();
    const targetCmd = (overrideCmd ?? command).trim();
    if (!targetCmd || runningCmd) return;
    setRunningCmd(true);
    try {
      const res = await authFetch('/api/terminal/exec', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-account-email': accountEmail,
        },
        body: JSON.stringify({ command: targetCmd, accountEmail }),
      });
      const data = await res.json();
      if (!data.ok) {
        setTerminalLogs((prev) => [
          {
            id: `${Date.now()}`,
            command: targetCmd,
            exitCode: 1,
            stdout: '',
            stderr: data.error || 'Command failed',
          },
          ...prev,
        ]);
        return;
      }
      setTerminalLogs((prev) => [
        {
          id: `${Date.now()}`,
          command: targetCmd,
          exitCode: data.result.exitCode,
          stdout: data.result.stdout,
          stderr: data.result.stderr,
        },
        ...prev,
      ]);
    } finally {
      setRunningCmd(false);
    }
  }

  useEffect(() => {
    void loadDir('');
    void openFile('mcp_server/server.py');
  }, [accountEmail]);

  const cmdRisk = classifyTerminalCommand(command);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          ملفات المشروع والوضع الطرفي
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          استعراض وقراءة ملفات المشروع مع تقييد التعديل بصلاحيات الحساب، وإزالة التنفيذ الطرفي عن البناء السحابي العام.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Files & Editor */}
        <section className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Folder className="h-4 w-4 text-teal-700" />
              مستعرض الملفات
              <span className="font-mono text-xs font-normal text-slate-500" dir="ltr">
                /{currentDir}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {currentDir && (
                <button
                  type="button"
                  onClick={() => {
                    const parts = currentDir.split('/').filter(Boolean);
                    parts.pop();
                    void loadDir(parts.join('/'));
                  }}
                  className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  المجلد الأعلى
                </button>
              )}
              <button
                type="button"
                onClick={() => void loadDir(currentDir)}
                aria-label="تحديث قائمة الملفات"
                className="rounded-lg border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {!canWriteFiles && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <Lock className="h-3.5 w-3.5 shrink-0" />
              <span>الحساب النشط يعمل بوضع القراءة فقط. لتعديل أو حذف الملفات، اعتمد صلاحية «تعديل وحذف الملفات» من نافذة الحساب.</span>
            </div>
          )}

          <form onSubmit={createFile} className="flex gap-2">
            <label htmlFor="new-file-path" className="sr-only">
              مسار الملف الجديد
            </label>
            <input
              id="new-file-path"
              type="text"
              dir="ltr"
              disabled={!canWriteFiles}
              value={newFilePath}
              onChange={(e) => setNewFilePath(e.target.value)}
              placeholder="data/notes.txt"
              className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-900 disabled:bg-slate-100 focus:border-teal-700 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!canWriteFiles}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              إنشاء ملف
            </button>
          </form>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            <div className="md:col-span-5 max-h-80 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
              {loadingFiles ? (
                <div className="p-4 text-xs text-slate-500">جارٍ التحميل...</div>
              ) : (
                entries.map((entry) => (
                  <div
                    key={entry.path}
                    className={`flex items-center justify-between gap-2 px-3 py-2 text-xs ${
                      selectedPath === entry.path ? 'bg-teal-50/70 font-semibold text-teal-900' : 'hover:bg-slate-50'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        entry.type === 'directory' ? void loadDir(entry.path) : void openFile(entry.path)
                      }
                      className="flex min-w-0 flex-1 items-center gap-2 text-right"
                    >
                      {entry.type === 'directory' ? (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                      ) : (
                        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                      )}
                      <span className="truncate font-mono" dir="ltr">
                        {entry.name}
                      </span>
                    </button>
                    {canWriteFiles && entry.type === 'file' && entry.path.startsWith('data/') && (
                      <button
                        type="button"
                        onClick={() => void deleteFile(entry.path)}
                        aria-label={`حذف ${entry.path}`}
                        className="rounded p-1 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="md:col-span-7 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-xs text-slate-600" dir="ltr">
                  {selectedPath || 'اختر ملفاً للمعاينة'}
                </span>
                <button
                  type="button"
                  disabled={!selectedPath || savingFile || !canWriteFiles}
                  onClick={() => void saveCurrentFile()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingFile ? 'جارٍ الحفظ...' : 'حفظ التغييرات'}
                </button>
              </div>
              <textarea
                aria-label="محرر محتوى الملف"
                dir="ltr"
                readOnly={!canWriteFiles}
                value={fileContent}
                onChange={(e) => setFileContent(e.target.value)}
                rows={13}
                className="w-full rounded-lg border border-slate-300 bg-slate-900 p-3 font-mono text-xs leading-relaxed text-slate-100 focus:border-teal-700 focus:outline-none"
              />
            </div>
          </div>

          {fileFeedback && (
            <div className="text-xs font-medium text-teal-800">{fileFeedback}</div>
          )}
        </section>

        {/* Terminal Runner (Local-Only Flag Gated) */}
        <section className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <TerminalIcon className="h-4 w-4 text-teal-700" />
              الطرفية التنفيذية (محلي فقط)
            </div>
            <span
              className={`text-xs font-medium ${
                !security?.localExecEnabled
                  ? 'text-slate-600'
                  : cmdRisk === 'blocked'
                  ? 'text-red-700'
                  : cmdRisk === 'elevated'
                  ? 'text-amber-700'
                  : 'text-emerald-700'
              }`}
            >
              {!security?.localExecEnabled
                ? 'محذوف في البناء السحابي'
                : `التصنيف: ${cmdRisk === 'blocked' ? 'محظور' : cmdRisk === 'elevated' ? 'صلاحية مرتفعة' : 'آمن'}`}
            </span>
          </div>

          {!security?.localExecEnabled ? (
            <div className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-slate-600" />
              <div className="space-y-1">
                <div className="font-semibold text-slate-900">تنفيذ الأوامر الطرفية معطّل في البناء السحابي</div>
                <p>
                  لأسباب أمنية، تم استبعاد أداة <code dir="ltr" className="font-mono">terminal_execute</code> بالكامل من الواجهة السحابية ونقاط <code dir="ltr" className="font-mono">/mcp</code>.
                  تعمل فقط محلياً عند ضبط <code dir="ltr" className="font-mono">MCP_BUILD_MODE=local</code> و <code dir="ltr" className="font-mono">MCP_ENABLE_LOCAL_EXEC=true</code> مع اعتماد صلاحية الحساب.
                </p>
              </div>
            </div>
          ) : (
            <>
              <form onSubmit={(e) => void runCommand(e)} className="flex gap-2">
                <label htmlFor="terminal-cmd" className="sr-only">
                  الأمر الطرفي
                </label>
                <input
                  id="terminal-cmd"
                  type="text"
                  dir="ltr"
                  disabled={!localTerminalAvailable}
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="ls -la mcp_server"
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 disabled:bg-slate-100 focus:border-teal-700 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={runningCmd || !localTerminalAvailable}
                  className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {runningCmd ? 'ينفّذ...' : 'تشغيل'}
                </button>
              </form>

              <div className="max-h-80 space-y-3 overflow-y-auto">
                {terminalLogs.map((log) => (
                  <div
                    key={log.id}
                    dir="ltr"
                    className="rounded-lg bg-slate-900 p-3 font-mono text-xs text-slate-100"
                  >
                    <div className="flex items-center justify-between border-b border-slate-800 pb-1.5 text-[11px] text-slate-400">
                      <span>$ {log.command}</span>
                      <span className={log.exitCode === 0 ? 'text-emerald-400' : 'text-red-400'}>
                        exit {log.exitCode}
                      </span>
                    </div>
                    {log.stdout && (
                      <pre className="mt-2 whitespace-pre-wrap text-slate-100">{log.stdout}</pre>
                    )}
                    {log.stderr && (
                      <pre className="mt-2 whitespace-pre-wrap text-red-300">{log.stderr}</pre>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
