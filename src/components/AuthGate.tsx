import { useState, type FormEvent } from 'react';
import { KeyRound, Lock } from 'lucide-react';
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
      setLocalError('يرجى إدخال رمز الوصول.');
      return;
    }
    setLocalError(null);
    setSubmitting(true);
    try {
      await onUnlock(cleaned);
      setToken('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'رمز الوصول غير صحيح');
    } finally {
      setSubmitting(false);
    }
  }

  const activeError = localError || errorMessage;

  return (
    <div className="mx-auto mt-14 max-w-md rounded-xl border border-slate-200 bg-white p-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white">
          <Lock className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-base font-bold text-slate-900">تسجيل الدخول إلى جارفِس</h1>
          <p className="mt-0.5 text-xs text-slate-500">
            وضع التشغيل: <span className="font-mono font-medium text-slate-700">{buildMode}</span>
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-5 space-y-4">
        <div>
          <label htmlFor="mcp-bearer-token" className="block text-xs font-medium text-slate-700">
            رمز الوصول (Bearer Token)
          </label>
          <input
            id="mcp-bearer-token"
            type="password"
            dir="ltr"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="أدخل الرمز لفتح الجلسة..."
            className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2.5 font-mono text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
          />
        </div>

        {activeError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800" role="alert">
            {activeError}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
        >
          <KeyRound className="h-4 w-4" />
          {submitting ? 'جارٍ التحقق...' : 'فتح المساعد'}
        </button>
      </form>
    </div>
  );
}
