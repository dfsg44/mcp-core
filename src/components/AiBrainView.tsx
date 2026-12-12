import { useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  BookmarkCheck,
  CheckCircle2,
  Mic,
  MicOff,
  Play,
  RefreshCw,
  Terminal,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import { MarkdownReply } from './MarkdownReply';
import type {
  AccountRecord,
  AiExecutionHistoryItem,
  JarvisDirective,
  JarvisMemoryItem,
  SecurityPosture,
  SystemMetrics,
} from '../types/mcp';

import type { AuthFetchFn } from '../App';

interface AiBrainViewProps {
  metrics: SystemMetrics | null;
  security: SecurityPosture | null;
  activeAccount: AccountRecord | null;
  history: AiExecutionHistoryItem[];
  directives: JarvisDirective[];
  memories: JarvisMemoryItem[];
  authFetch: AuthFetchFn;
  onExecutePrompt: (prompt: string, directiveId?: string) => Promise<AiExecutionHistoryItem | undefined>;
  onRefreshMetrics: () => Promise<void>;
  onSaveMemory: (key: string, value: string) => Promise<void>;
}

const PRESET_PROMPTS = [
  'افحص حالة النظام وموارد الحاسوب والعمليات النشطة الآن',
  'استعرض ملفات مجلد mcp_server وملخص أدوات Python MCP المتاحة',
  'اعرض جميع جداول قاعدة البيانات SQLite وعدد السجلات في كل جدول',
  'تذكّر أنني أفضل تقارير النظام مختصرة وباللغة العربية الفصحى',
];

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function AiBrainView({
  metrics,
  security,
  activeAccount,
  history,
  directives,
  memories,
  authFetch,
  onExecutePrompt,
  onRefreshMetrics,
  onSaveMemory,
}: AiBrainViewProps) {
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [voiceOutputEnabled, setVoiceOutputEnabled] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceFeedback, setVoiceFeedback] = useState<string | null>(null);

  const [memKey, setMemKey] = useState('');
  const [memValue, setMemValue] = useState('');
  const [savingMem, setSavingMem] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  async function speakText(itemId: string, text: string) {
    if (!text.trim()) return;
    setSpeakingId(itemId);
    setVoiceFeedback(null);
    try {
      const res = await authFetch('/api/ai/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const data = await res.json();
      if (!data.ok || !data.audioBase64) {
        throw new Error(data.error || 'تعذر توليد الصوت');
      }
      if (audioRef.current) {
        audioRef.current.pause();
      }
      const audio = new Audio(`data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`);
      audioRef.current = audio;
      audio.onended = () => setSpeakingId(null);
      audio.onerror = () => setSpeakingId(null);
      await audio.play();
    } catch (err) {
      setSpeakingId(null);
      setVoiceFeedback(err instanceof Error ? err.message : 'تعذر تشغيل الصوت');
    }
  }

  async function runAndMaybeSpeak(text: string, directiveId?: string) {
    if (running) return;
    setRunning(true);
    setVoiceFeedback(null);
    try {
      const result = await onExecutePrompt(text, directiveId);
      if (voiceOutputEnabled && result && !result.error && result.reply) {
        void speakText(result.id, result.reply);
      }
    } finally {
      setRunning(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!prompt.trim() || running) return;
    const text = prompt.trim();
    setPrompt('');
    await runAndMaybeSpeak(text);
  }

  function toggleMic() {
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceFeedback('المتصفح الحالي لا يدعم الإدخال الصوتي المباشر؛ يمكنك كتابة الأمر أو تفعيل الرد الصوتي.');
      return;
    }

    const rec = new SpeechRec();
    rec.lang = 'ar-SA';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      if (transcript.trim()) {
        setPrompt(transcript.trim());
        void runAndMaybeSpeak(transcript.trim());
      }
    };
    rec.onerror = () => {
      setListening(false);
      setVoiceFeedback('تعذر التقاط الصوت من الميكروفون.');
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setVoiceFeedback(null);
    setListening(true);
    rec.start();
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
    <div className="space-y-6">
      {/* JARVIS Executive Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div
            aria-hidden="true"
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white"
          >
            <svg viewBox="0 0 40 40" className="h-8 w-8">
              <circle
                cx="20"
                cy="20"
                r="16"
                fill="none"
                stroke="#cbd5e1"
                strokeWidth="1.5"
              />
              <circle
                cx="20"
                cy="20"
                r="11"
                fill="none"
                stroke={running || speakingId ? '#0f766e' : '#334155'}
                strokeWidth="2"
                strokeDasharray="18 8"
              />
              <circle
                cx="20"
                cy="20"
                r="4"
                fill={running || speakingId ? '#0f766e' : '#0f172a'}
              />
            </svg>
          </div>
          <div>
            <h1 className="text-balance text-2xl font-bold text-slate-900">
              نواة جارفِس الذكية (JARVIS Core)
            </h1>
            <p className="mt-0.5 text-sm text-slate-600">
              أوامر نصية وصوتية مع ذاكرة مستمرة للحساب، وبروتوكولات فحص عبر أدوات Python MCP ({security?.localExecEnabled ? 'وضع محلي كامل' : 'بناء سحابي آمن بدون Shell/SQL'}).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setVoiceOutputEnabled((v) => !v)}
            aria-pressed={voiceOutputEnabled}
            className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              voiceOutputEnabled
                ? 'border-teal-700 bg-teal-700 text-white'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {voiceOutputEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            {voiceOutputEnabled ? 'النطق الصوتي مفعّل' : 'تفعيل صوت جارفِس'}
          </button>

          <button
            type="button"
            onClick={() => void onRefreshMetrics()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            تحديث القراءات
          </button>
        </div>
      </div>

      {/* System Telemetry KPI Strip */}
      <section aria-label="مؤشرات النظام الحية" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">المعالج وبيئة التشغيل</div>
          <div className="mt-2 text-xl font-bold text-slate-900 tabular-nums">
            {metrics ? `${metrics.cpuCores} أنوية` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-600" dir="ltr">
            {metrics ? `${metrics.os} ${metrics.arch} · Python ${metrics.pythonVersion}` : 'جارٍ القراءة...'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">الذاكرة النشطة (RAM)</div>
          <div className="mt-2 text-xl font-bold text-slate-900 tabular-nums">
            {metrics ? `${metrics.memory.percent}%` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-600 tabular-nums" dir="ltr">
            {metrics ? `${metrics.memory.usedMb} / ${metrics.memory.totalMb} MB` : 'جارٍ القراءة...'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">التخزين المتاح</div>
          <div className="mt-2 text-xl font-bold text-slate-900 tabular-nums">
            {metrics ? `${metrics.disk.freeGb} GB` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-600 tabular-nums" dir="ltr">
            {metrics ? `${metrics.disk.usedGb} / ${metrics.disk.totalGb} GB used` : 'جارٍ القراءة...'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">صلاحيات الحساب النشط</div>
          <div className="mt-2 text-xl font-bold text-emerald-700 tabular-nums">
            {activeAccount
              ? `${activeAccount.capabilities.length} / 8 (${activeAccount.approvalStatus === 'approved' ? 'معتمد' : 'قراءة فقط'})`
              : '4 / 8 (قراءة فقط)'}
          </div>
          <div className="mt-1 truncate text-xs text-slate-600" dir="ltr">
            {activeAccount
              ? `${activeAccount.email} · ${activeAccount.approvalStatus === 'approved' ? 'Approved' : 'Read-Only'}`
              : 'admin@mcp-core.local · Read-Only'}
          </div>
        </div>
      </section>

      {/* Command Bar */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="ai-command-input" className="text-sm font-semibold text-slate-900">
              وجّه جارفِس لتنفيذ أي مهمة في النظام أو السحابة
            </label>
            <span className="text-xs text-slate-500">
              {security?.localExecEnabled ? 'وضع محلي كامل' : '15 أداة سحابية آمنة (بدون Shell/SQL)'} · ذاكرة مستمرة مفعلة
            </span>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              id="ai-command-input"
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="مثال: يا جارفِس افحص صحة النظام والعمليات النشطة وتأكد من جاهزية السحابة..."
              className="flex-1 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
            />
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={toggleMic}
                aria-label={listening ? 'إيقاف الاستماع الصوتي' : 'إرسال أمر صوتي عبر الميكروفون'}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3.5 py-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  listening
                    ? 'border-red-600 bg-red-50 text-red-700'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                {listening ? 'جارٍ الاستماع...' : 'صوت'}
              </button>
              <button
                type="submit"
                disabled={running || !prompt.trim()}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Play className="h-4 w-4" />
                {running ? 'جارفِس ينفّذ...' : 'تنفيذ الأمر'}
              </button>
            </div>
          </div>

          {voiceFeedback && (
            <p className="text-xs text-amber-800" role="status">
              {voiceFeedback}
            </p>
          )}
        </form>

        <div className="mt-4 flex flex-wrap gap-2">
          {PRESET_PROMPTS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={running}
              onClick={() => void runAndMaybeSpeak(preset)}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-right text-xs font-medium text-slate-700 transition-colors hover:border-teal-700/40 hover:bg-teal-50/50 hover:text-teal-900 disabled:opacity-50"
            >
              {preset}
            </button>
          ))}
        </div>
      </section>

      {/* Main Split: Directives + Long-Term Memory vs Execution Feed */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <aside className="lg:col-span-4 space-y-6">
          {/* Proactive JARVIS Directives */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3 text-sm font-semibold text-slate-900">
              <Zap className="h-4 w-4 text-teal-700" />
              بروتوكولات جارفِس التلقائية
            </div>
            <div className="space-y-2.5">
              {directives.map((dir) => (
                <div key={dir.id} className="rounded-lg border border-slate-200 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">{dir.title}</span>
                    <span className="text-[11px] text-slate-500">{dir.schedule_label}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      {dir.last_run_at
                        ? `آخر تشغيل: ${new Date(dir.last_run_at).toLocaleTimeString('en-GB')}`
                        : 'جاهز للتنفيذ'}
                    </span>
                    <button
                      type="button"
                      disabled={running}
                      onClick={() => void runAndMaybeSpeak(dir.prompt, dir.id)}
                      className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      تشغيل البروتوكول
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Long-Term JARVIS Memory */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3 text-sm font-semibold text-slate-900">
              <BookmarkCheck className="h-4 w-4 text-teal-700" />
              ذاكرة جارفِس الدائمة للحساب
            </div>

            <form onSubmit={handleMemorySubmit} className="space-y-2">
              <label htmlFor="mem-key" className="sr-only">
                عنوان التفضيل أو المعلومة
              </label>
              <input
                id="mem-key"
                type="text"
                value={memKey}
                onChange={(e) => setMemKey(e.target.value)}
                placeholder="مفتاح الذاكرة (مثال: وضع_التقارير)"
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
              />
              <div className="flex gap-2">
                <label htmlFor="mem-val" className="sr-only">
                  القيمة المحفوظة
                </label>
                <input
                  id="mem-val"
                  type="text"
                  value={memValue}
                  onChange={(e) => setMemValue(e.target.value)}
                  placeholder="القاعدة أو التفضيل..."
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:border-teal-700 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingMem || !memKey.trim() || !memValue.trim()}
                  className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  حفظ
                </button>
              </div>
            </form>

            {memories.length === 0 ? (
              <p className="text-xs text-slate-500">
                لم تُسجّل قواعد دائمة لهذا الحساب بعد. اطلب من جارفِس تذكّر أي تفضيل أو أضفه هنا.
              </p>
            ) : (
              <div className="max-h-52 space-y-2 overflow-y-auto">
                {memories.map((m) => (
                  <div key={m.id} className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs">
                    <div className="font-semibold text-slate-900">{m.memory_key}</div>
                    <div className="mt-0.5 text-slate-600">{m.memory_value}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </aside>

        {/* Execution History & Tool Trace */}
        <section aria-label="سجل تنفيذ جارفِس" className="lg:col-span-8 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">سجل قرارات جارفِس وتتبع الأدوات</h2>

          {history.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
              <Terminal className="mx-auto h-8 w-8 text-slate-400" />
              <p className="mt-3 text-sm font-medium text-slate-800">
                جارفِس في وضع الاستعداد الكامل
              </p>
              <p className="mt-1 text-xs text-slate-500">
                اكتب أمراً أو شغّل أحد البروتوكولات التلقائية ليبدأ جارفِس باستدعاء أدوات Python MCP وتقديم الإحاطة التنفيذية.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {history.map((item) => (
                <article
                  key={item.id}
                  className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                    <div className="text-sm font-semibold text-slate-900">{item.prompt}</div>
                    <div className="flex items-center gap-3">
                      {!item.error && (
                        <button
                          type="button"
                          onClick={() => void speakText(item.id, item.reply)}
                          disabled={speakingId === item.id}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                        >
                          <Volume2 className="h-3 w-3" />
                          {speakingId === item.id ? 'يتحدث...' : 'استماع'}
                        </button>
                      )}
                      <span className="text-xs text-slate-500 tabular-nums" dir="ltr">
                        {item.model} · {item.steps.length} tools · {new Date(item.createdAt).toLocaleTimeString('en-GB')}
                      </span>
                    </div>
                  </div>

                  {item.error ? (
                    <div className="flex min-w-0 items-start gap-2 overflow-hidden rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span className="min-w-0 break-words">{item.error}</span>
                    </div>
                  ) : (
                    <MarkdownReply content={item.reply} />
                  )}

                  {item.steps.length > 0 && (
                    <div className="space-y-2 border-t border-slate-100 pt-3">
                      <div className="text-xs font-semibold text-slate-600">تفاصيل استدعاء أدوات MCP</div>
                      <div className="space-y-2">
                        {item.steps.map((step, idx) => (
                          <details
                            key={`${item.id}-${idx}`}
                            className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                          >
                            <summary className="flex cursor-pointer items-center justify-between gap-3 text-xs">
                              <span className="flex min-w-0 items-center gap-2 truncate font-mono font-semibold text-slate-800" dir="ltr">
                                {step.status === 'ok' ? (
                                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                                ) : (
                                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-600" />
                                )}
                                <span className="truncate">
                                  {step.tool}({JSON.stringify(step.args)})
                                </span>
                              </span>
                              <span className="shrink-0 text-slate-500 tabular-nums" dir="ltr">
                                {step.status === 'ok' ? 'نجح' : 'خطأ'} · {step.durationMs}ms
                              </span>
                            </summary>
                            <pre
                              dir="ltr"
                              className="mt-2 max-h-56 overflow-auto rounded-md bg-slate-900 p-3 font-mono text-xs text-slate-100"
                            >
                              {step.resultPreview}
                            </pre>
                          </details>
                        ))}
                      </div>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
