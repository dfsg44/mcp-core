import { useState, type FormEvent } from 'react';
import { KeyRound, Lock, ShieldCheck } from 'lucide-react';
import type { BuildMode } from '../lib/mcp-policy';

interface AuthGateProps {
  buildMode: BuildMode;
  errorMessage?: string | null;
  onUnlock: (token: string) => Promise<void>;
}

export function AuthGate({ buildMode, errorMessage, onUnlock }: AuthGateProps) {
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = token.trim();
    if (!cleaned) {
      setLocalError('يرجى إدخال رمز الوصول Bearer Token.');
      return;
    }
    setLocalError(null);
    setSubmitting(true);
    try {
      await onUnlock(cleaned);
      setToken('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'فشل التحقق من الرمز (401)');
    } finally {
      setSubmitting(false);
    }
  }

  const activeError = localError || errorMessage;

  return (
    <div className="mx-auto mt-10 max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex items-start gap-3 border-b border-slate-100 pb-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white">
          <Lock className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-lg font-bold text-slate-900">
            بوابة مصادقة MCP السحابية الآمنة
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            وضع التشغيل الحالي:{' '}
            <code dir="ltr" className="font-mono font-semibold text-slate-900">
              {buildMode}
            </code>
            . جميع نقاط <code dir="ltr" className="font-mono">/api/*</code> و{' '}
            <code dir="ltr" className="font-mono">/mcp</code> و{' '}
            <code dir="ltr" className="font-mono">/sse</code> محمية بمصادقة{' '}
            <code dir="ltr" className="font-mono">Bearer Token</code> وترفض أي طلب غير مصادق عليه بحالة{' '}
            <code dir="ltr" className="font-mono">401</code> (باستثناء <code dir="ltr" className="font-mono">/health</code> المختصرة).
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <div>
          <label htmlFor="mcp-bearer-token" className="block text-xs font-semibold text-slate-800">
            رمز المصادقة السحابي (MCP_CLOUD_TOKEN)
          </label>
          <div className="relative mt-1.5">
            <input
              id="mcp-bearer-token"
              type="password"
              dir="ltr"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="أدخل رمز Bearer Token للجلسة الحالية..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2.5 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500">
            يُحتفظ بالرمز في ذاكرة المتصفح المؤقتة (React Memory) فقط أثناء الجلسة ولا يُحفظ في <code dir="ltr">localStorage</code> ولا يُطبع في السجلات.
          </p>
        </div>

        {activeError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800" role="alert">
            {activeError}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
        >
          <KeyRound className="h-4 w-4" />
          {submitting ? 'جارٍ التحقق من المصادقة...' : 'فتح الجلسة المصادق عليها'}
        </button>
      </form>

      <div className="mt-5 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
        <span>
          <strong>ملاحظة الخصوصية:</strong> تبقى سجلات الحسابات والذاكرة المحلية في SQLite داخل الخادم، ولا تُرسل أي بيانات إلى Gemini إلا عند تشغيل أوامر العقل الذكي في غير البناء العام، دون إرسال الرموز أو الأسرار أبداً.
        </span>
      </div>
    </div>
  );
}
