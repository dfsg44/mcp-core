import { useEffect, useState, type FormEvent } from 'react';
import { Check, Lock, ShieldAlert, ShieldCheck, UserPlus, X } from 'lucide-react';
import { CAPABILITY_CATALOG, PRIVILEGED_CAPABILITIES, type CapabilityId } from '../lib/mcp-policy';
import type { AccountRecord, SecurityPosture } from '../types/mcp';

interface AccountModalProps {
  isOpen: boolean;
  onClose: () => void;
  accounts: AccountRecord[];
  activeAccount: AccountRecord | null;
  security: SecurityPosture | null;
  onOpenAccount: (input: { name: string; email: string }) => Promise<void>;
  onApproveCapabilities: (email: string, capabilities: CapabilityId[]) => Promise<void>;
  onRevokeCapabilities: (email: string) => Promise<void>;
  onSwitchAccount: (account: AccountRecord) => void;
}

export function AccountModal({
  isOpen,
  onClose,
  accounts,
  activeAccount,
  security,
  onOpenAccount,
  onApproveCapabilities,
  onRevokeCapabilities,
  onSwitchAccount,
}: AccountModalProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [approving, setApproving] = useState(false);
  const [selectedPrivileged, setSelectedPrivileged] = useState<CapabilityId[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (activeAccount) {
      setSelectedPrivileged(
        activeAccount.capabilities.filter((c) =>
          (PRIVILEGED_CAPABILITIES as readonly string[]).includes(c),
        ),
      );
    }
  }, [activeAccount]);

  if (!isOpen) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !email.includes('@')) {
      setError('يرجى إدخال بريد إلكتروني صحيح لفتح الحساب.');
      return;
    }
    setSubmitting(true);
    try {
      await onOpenAccount({ name: name.trim(), email: email.trim() });
      setName('');
      setEmail('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر فتح الحساب');
    } finally {
      setSubmitting(false);
    }
  }

  function togglePrivileged(cap: CapabilityId) {
    setSelectedPrivileged((prev) =>
      prev.includes(cap) ? prev.filter((c) => c !== cap) : [...prev, cap],
    );
  }

  async function handleApprove() {
    if (!activeAccount) return;
    setApproving(true);
    setError(null);
    try {
      await onApproveCapabilities(activeAccount.email, selectedPrivileged);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر اعتماد الصلاحيات');
    } finally {
      setApproving(false);
    }
  }

  async function handleRevoke() {
    if (!activeAccount) return;
    setApproving(true);
    setError(null);
    try {
      await onRevokeCapabilities(activeAccount.email);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر سحب الصلاحيات');
    } finally {
      setApproving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-modal-title"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 id="account-modal-title" className="text-lg font-bold text-slate-900">
              إدارة الحسابات وصلاحيات الوصول الآمن
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              تُفتح جميع الحسابات الجديدة بصلاحيات القراءة فقط افتراضياً، وتتطلب صلاحيات الكتابة أو التنفيذ اعتماداً صريحاً.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق نافذة الحسابات"
            className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 hover:text-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {activeAccount && (
          <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-slate-900">{activeAccount.name}</div>
                <div className="mt-0.5 text-xs text-slate-600" dir="ltr">
                  {activeAccount.email} · {activeAccount.role}
                </div>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                  activeAccount.approvalStatus === 'approved' ? 'text-amber-700' : 'text-emerald-700'
                }`}
              >
                {activeAccount.approvalStatus === 'approved' ? (
                  <ShieldAlert className="h-4 w-4" />
                ) : (
                  <ShieldCheck className="h-4 w-4" />
                )}
                {activeAccount.approvalStatus === 'approved'
                  ? `صلاحيات موسعة معتمدة (${activeAccount.capabilities.length}/8)`
                  : `وضع القراءة فقط (${activeAccount.capabilities.length}/8)`}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 border-t border-slate-200 pt-3 sm:grid-cols-2">
              {CAPABILITY_CATALOG.map((cap) => {
                const enabled = activeAccount.capabilities.includes(cap.id);
                const isPriv = cap.tier === 'privileged';
                const checked = isPriv ? selectedPrivileged.includes(cap.id) : true;
                const disabledByCloud =
                  !security?.localExecEnabled && (cap.id === 'terminal_exec' || cap.id === 'db_write');

                return (
                  <label
                    key={cap.id}
                    className={`flex items-start gap-2 rounded-md border p-2 text-xs ${
                      enabled ? 'border-emerald-200 bg-white' : 'border-slate-200 bg-slate-100/60'
                    }`}
                  >
                    {isPriv ? (
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabledByCloud}
                        onChange={() => togglePrivileged(cap.id)}
                        className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-teal-700"
                      />
                    ) : (
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-slate-900">
                        {cap.labelAr}
                        {disabledByCloud ? ' (محذوف سحابياً)' : ''}
                      </span>
                      <span className="block text-[11px] text-slate-500">{cap.descriptionAr}</span>
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-3">
              {activeAccount.approvalStatus === 'approved' && (
                <button
                  type="button"
                  disabled={approving}
                  onClick={() => void handleRevoke()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Lock className="h-3.5 w-3.5" />
                  إرجاع إلى القراءة فقط
                </button>
              )}
              <button
                type="button"
                disabled={approving || selectedPrivileged.length === 0}
                onClick={() => void handleApprove()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {approving ? 'جارٍ الاعتماد...' : 'اعتماد الصلاحيات المحددة صراحةً'}
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">فتح حساب جديد (يبدأ بوضع القراءة فقط)</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="acc-name" className="block text-xs font-medium text-slate-700">
                اسم المشغّل أو المطور
              </label>
              <input
                id="acc-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="مثال: خالد المهندس"
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="acc-email" className="block text-xs font-medium text-slate-700">
                البريد الإلكتروني للحساب
              </label>
              <input
                id="acc-email"
                type="email"
                required
                dir="ltr"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@cloud-mcp.local"
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>
          </div>

          {error && (
            <p className="text-xs font-medium text-red-700" role="alert">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-3">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <UserPlus className="h-4 w-4" />
              {submitting ? 'جارٍ الفتح...' : 'فتح الحساب (قراءة فقط افتراضياً)'}
            </button>
          </div>
        </form>

        <div className="mt-6 border-t border-slate-200 pt-5">
          <h3 className="text-sm font-semibold text-slate-900">الحسابات المحفوظة</h3>
          <div className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200">
            {accounts.map((acc) => {
              const isCurrent = activeAccount?.email === acc.email;
              return (
                <div
                  key={acc.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div>
                    <div className="text-sm font-medium text-slate-900">{acc.name}</div>
                    <div className="text-xs text-slate-500" dir="ltr">
                      {acc.email} · {acc.approvalStatus === 'approved' ? 'معتمد' : 'قراءة فقط'} · {acc.capabilities.length}/8
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onSwitchAccount(acc);
                      onClose();
                    }}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                      isCurrent
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'border border-slate-300 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {isCurrent ? 'الحساب الحالي النشط' : 'تبديل إلى هذا الحساب'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
