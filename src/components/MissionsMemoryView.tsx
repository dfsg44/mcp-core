import { useState, type FormEvent } from 'react';
import { Check, Plus, RefreshCw, ShieldAlert, Trash2, X } from 'lucide-react';
import type { AutonomousRadarData } from '../types/mcp';

interface MissionsMemoryViewProps {
  radar: AutonomousRadarData;
  onRefresh: () => Promise<void>;
  onAddTask: (title: string) => Promise<void>;
  onCompleteTask: (taskId: number) => Promise<void>;
  onDecideApproval: (approvalId: string, decision: 'approved' | 'rejected') => Promise<void>;
  onAckCheckpoint: (checkpointId: string) => Promise<void>;
  onSaveMemory: (key: string, value: string) => Promise<void>;
  onDeleteMemory: (key: string) => Promise<void>;
}

export function MissionsMemoryView({
  radar,
  onRefresh,
  onAddTask,
  onCompleteTask,
  onDecideApproval,
  onAckCheckpoint,
  onSaveMemory,
  onDeleteMemory,
}: MissionsMemoryViewProps) {
  const [taskTitle, setTaskTitle] = useState('');
  const [addingTask, setAddingTask] = useState(false);
  const [memKey, setMemKey] = useState('');
  const [memValue, setMemValue] = useState('');
  const [savingMem, setSavingMem] = useState(false);

  const pendingApprovals = radar.approvals.filter((a) => a.status === 'pending');
  const openTasks = radar.tasks.filter((t) => t.status !== 'done');
  const doneTasks = radar.tasks.filter((t) => t.status === 'done').slice(0, 6);
  const activeCheckpoints = radar.checkpoints.filter((c) => c.status === 'pending');

  async function handleTaskSubmit(e: FormEvent) {
    e.preventDefault();
    if (!taskTitle.trim() || addingTask) return;
    setAddingTask(true);
    try {
      await onAddTask(taskTitle.trim());
      setTaskTitle('');
    } finally {
      setAddingTask(false);
    }
  }

  async function handleMemorySubmit(e: FormEvent) {
    e.preventDefault();
    if (!memKey.trim() || !memValue.trim() || savingMem) return;
    setSavingMem(true);
    try {
      await onSaveMemory(memKey.trim(), memValue.trim());
      setMemKey('');
      setMemValue('');
    } finally {
      setSavingMem(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">المهام والموافقات والذاكرة</h1>
          <p className="mt-1 text-xs text-slate-500">
            متابعة المهام التي يخططها المساعد تلقائياً، اعتماد الطلبات المعلّقة، وإدارة الذاكرة الدائمة.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onRefresh()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          تحديث
        </button>
      </div>

      {/* Pending Approvals */}
      {pendingApprovals.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50/50 p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-900">
            <ShieldAlert className="h-4 w-4 text-amber-700" />
            طلبات تنتظر موافقتك ({pendingApprovals.length})
          </div>
          <div className="divide-y divide-amber-200/70">
            {pendingApprovals.map((apr) => (
              <div key={apr.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-1 last:pb-0">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-slate-900">{apr.summary}</div>
                  <div className="mt-0.5 text-xs text-slate-500" dir="ltr">
                    {apr.domain} · {apr.action} · {apr.risk_level}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void onDecideApproval(apr.id, 'approved')}
                    className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap"
                  >
                    <Check className="h-3.5 w-3.5" />
                    موافقة
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDecideApproval(apr.id, 'rejected')}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <X className="h-3.5 w-3.5" />
                    رفض
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Active Tasks & Missions */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            المهام النشطة ({openTasks.length})
          </h2>
        </div>

        <form onSubmit={handleTaskSubmit} className="flex gap-2">
          <label htmlFor="new-task-title" className="sr-only">
            عنوان المهمة الجديدة
          </label>
          <input
            id="new-task-title"
            type="text"
            value={taskTitle}
            onChange={(e) => setTaskTitle(e.target.value)}
            placeholder="أضف مهمة جديدة يدوياً..."
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
          />
          <button
            type="submit"
            disabled={addingTask || !taskTitle.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            إضافة
          </button>
        </form>

        {openTasks.length === 0 ? (
          <p className="text-xs text-slate-500">
            لا توجد مهام معلقة حالياً. يمكنك طلب مهمة جديدة من المساعد في التبويب الأول وسيقوم بتخطيطها هنا.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {openTasks.map((task) => (
              <div key={task.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-slate-900">{task.title}</div>
                  {task.description && (
                    <div className="mt-0.5 text-xs text-slate-500">{task.description}</div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void onCompleteTask(task.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <Check className="h-3.5 w-3.5 text-teal-700" />
                  تم
                </button>
              </div>
            ))}
          </div>
        )}

        {doneTasks.length > 0 && (
          <details className="border-t border-slate-100 pt-3">
            <summary className="cursor-pointer text-xs font-medium text-slate-500 hover:text-slate-800">
              المهام المنجزة مؤخراً ({doneTasks.length})
            </summary>
            <div className="mt-2 divide-y divide-slate-100">
              {doneTasks.map((task) => (
                <div key={task.id} className="py-2 text-xs text-slate-500">
                  <span className="font-medium text-slate-700">{task.title}</span>
                  {task.outcome_note && <span> — {task.outcome_note}</span>}
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      {/* Active Checkpoints */}
      {activeCheckpoints.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">نقاط استئناف العمل</h2>
          <div className="divide-y divide-slate-100">
            {activeCheckpoints.map((chk) => (
              <div key={chk.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-slate-900">{chk.title}</div>
                  <div className="mt-0.5 text-xs text-slate-600">{chk.summary}</div>
                  <div className="mt-1 text-xs text-teal-800">الخطوة التالية: {chk.next_step}</div>
                </div>
                <button
                  type="button"
                  onClick={() => void onAckCheckpoint(chk.id)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  تأكيد الاستئناف
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Long-Term Memory */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <h2 className="text-sm font-semibold text-slate-900">الذاكرة الدائمة للحساب ({radar.facts.length})</h2>

        <form onSubmit={handleMemorySubmit} className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={memKey}
            onChange={(e) => setMemKey(e.target.value)}
            placeholder="العنوان (مثال: أسلوب_الرد)"
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none sm:w-48"
          />
          <input
            type="text"
            value={memValue}
            onChange={(e) => setMemValue(e.target.value)}
            placeholder="التفصيل أو القاعدة..."
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
          />
          <button
            type="submit"
            disabled={savingMem || !memKey.trim() || !memValue.trim()}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            حفظ
          </button>
        </form>

        {radar.facts.length === 0 ? (
          <p className="text-xs text-slate-500">
            لا توجد معلومات محفوظة بعد. سيحفظ جارفِس تفضيلاتك تلقائياً أثناء المحادثة.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {radar.facts.map((fact) => (
              <div key={fact.id} className="flex items-center justify-between gap-3 py-2.5 text-xs">
                <div className="min-w-0 flex-1">
                  <span className="font-semibold text-slate-900">{fact.memory_key}</span>
                  <span className="mx-1.5 text-slate-400">·</span>
                  <span className="text-slate-600">{fact.memory_value}</span>
                </div>
                <button
                  type="button"
                  aria-label={`حذف ${fact.memory_key}`}
                  onClick={() => void onDeleteMemory(fact.memory_key)}
                  className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
