import { useEffect, useState, type FormEvent } from 'react';
import { Check, Lock, ShieldCheck, UserPlus, X } from 'lucide-react';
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

  const availablePrivileged = PRIVILEGED_CAPABILITIES.filter(
    (cap) => security?.localExecEnabled || (cap !== 'terminal_exec' && cap !== 'db_write'),
  );

  async function handleEnableAutonomous() {
    if (!activeAccount) return;
    setApproving(true);
    setError(null);
    try {
      await onApproveCapabilities(activeAccount.email, [...availablePrivileged]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تفعيل الصلاحيات');
    } finally {
      setApproving(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !email.includes('@')) {
      setError('يرجى إدخال بريد إلكتروني صحيح.');
      return;
    }
    setSubmitting(true);
    try {
      await onOpenAccount({ name: name.trim(), email: email.trim() });
      setName('');
      setEmail('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء الحساب');
    } finally {
      setSubmitting(false);
    }
  }

  function togglePrivileged(cap: CapabilityId) {
    setSelectedPrivileged((prev) =>
      prev.includes(cap) ? prev.filter((c) => c !== cap) : [...prev, cap],
    );
  }

  async function handleApproveSelected() {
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
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 space-y-6">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 id="account-modal-title" className="text-base font-bold text-slate-900">
              الحساب والصلاحيات
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              تحكّم بوضع المساعد المستقل أو تبديل الحساب النشط.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 hover:text-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {activeAccount && (
          <div className="space-y-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-slate-900">{activeAccount.name}</div>
                <div className="text-xs text-slate-500" dir="ltr">
                  {activeAccount.email}
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
                <ShieldCheck className="h-4 w-4 text-teal-700" />
                {activeAccount.approvalStatus === 'approved' ? 'صلاحيات تنفيذ مستقلة' : 'وضع القراءة الآمن'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={approving}
                onClick={() => void handleEnableAutonomous()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                تفعيل الصلاحيات الكاملة للمساعد
              </button>

              {activeAccount.approvalStatus === 'approved' && (
                <button
                  type="button"
                  disabled={approving}
                  onClick={() => void handleRevoke()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Lock className="h-3.5 w-3.5" />
                  العودة للقراءة فقط
                </button>
              )}
            </div>

            <details className="border-t border-slate-200 pt-3">
              <summary className="cursor-pointer text-xs font-medium text-slate-600 hover:text-slate-900">
                تخصيص الصلاحيات التفصيلية ({activeAccount.capabilities.length}/8)
              </summary>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {CAPABILITY_CATALOG.map((cap) => {
                  const isPriv = cap.tier === 'privileged';
                  const checked = isPriv ? selectedPrivileged.includes(cap.id) : true;
                  const disabledByCloud =
                    !security?.localExecEnabled && (cap.id === 'terminal_exec' || cap.id === 'db_write');
                  return (
                    <label
                      key={cap.id}
                      className="flex items-start gap-2 rounded-md border border-slate-200 bg-white p-2 text-xs"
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
                      <span className="min-w-0 flex-1 text-slate-800">
                        {cap.labelAr}
                        {disabledByCloud ? ' (محلي فقط)' : ''}
                      </span>
                    </label>
                  );
                })}
              </div>
              <button
                type="button"
                disabled={approving || selectedPrivileged.length === 0}
                onClick={() => void handleApproveSelected()}
                className="mt-3 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                حفظ التخصيص
              </button>
            </details>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3 border-t border-slate-100 pt-4">
          <div className="text-xs font-semibold text-slate-900">إضافة حساب جديد</div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="الاسم"
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
            />
            <input
              type="email"
              required
              dir="ltr"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </div>
          {error && (
            <p className="text-xs text-red-700" role="alert">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
          >
            <UserPlus className="h-3.5 w-3.5" />
            {submitting ? 'جارٍ الإضافة...' : 'إضافة الحساب'}
          </button>
        </form>

        {accounts.length > 1 && (
          <div className="space-y-2 border-t border-slate-100 pt-4">
            <div className="text-xs font-semibold text-slate-900">التبديل السريع</div>
            <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {accounts.map((acc) => {
                const isCurrent = activeAccount?.email === acc.email;
                return (
                  <div key={acc.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900">{acc.name}</div>
                      <div className="truncate text-slate-500" dir="ltr">
                        {acc.email}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onSwitchAccount(acc);
                        onClose();
                      }}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                        isCurrent ? 'bg-teal-50 text-teal-800' : 'border border-slate-300 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {isCurrent ? 'نشط' : 'تبديل'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
