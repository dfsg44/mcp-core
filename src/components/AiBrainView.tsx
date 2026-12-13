import { useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Mic,
  MicOff,
  Send,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { MarkdownReply } from './MarkdownReply';
import type {
  AccountRecord,
  AiExecutionHistoryItem,
  AutonomousApproval,
  AutonomousTask,
  JarvisDirective,
  SecurityPosture,
} from '../types/mcp';

import type { AuthFetchFn } from '../App';

interface AiBrainViewProps {
  security: SecurityPosture | null;
  activeAccount: AccountRecord | null;
  history: AiExecutionHistoryItem[];
  directives: JarvisDirective[];
  openTasks: AutonomousTask[];
  pendingApprovals: AutonomousApproval[];
  autonomousMode: 'auto' | 'assist';
  onChangeAutonomousMode: (mode: 'auto' | 'assist') => void;
  onOpenMissions: () => void;
  authFetch: AuthFetchFn;
  onExecutePrompt: (prompt: string, directiveId?: string) => Promise<AiExecutionHistoryItem | undefined>;
}

const STARTER_PROMPTS = [
  'افحص حالة النظام والملفات والعمليات النشطة الآن',
  'خطط لمهمة مراجعة المشروع وقواعد البيانات ونفّذها تلقائياً',
  'اعرض ملخص المهام المفتوحة والذاكرة المحفوظة',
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
  security,
  activeAccount,
  history,
  directives,
  openTasks,
  pendingApprovals,
  autonomousMode,
  onChangeAutonomousMode,
  onOpenMissions,
  authFetch,
  onExecutePrompt,
}: AiBrainViewProps) {
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [voiceOutputEnabled, setVoiceOutputEnabled] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceFeedback, setVoiceFeedback] = useState<string | null>(null);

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
      setVoiceFeedback('المتصفح الحالي لا يدعم الإدخال الصوتي المباشر؛ يمكنك الكتابة أو تفعيل الرد الصوتي.');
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

  const orderedHistory = [...history].reverse();

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      {/* Clean single-row assistant header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">المساعد الذكي المستقل</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>
              {activeAccount?.approvalStatus === 'approved' ? 'صلاحيات تنفيذ مستقلة' : 'وضع القراءة الآمن'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{security?.localExecEnabled ? 'تشغيل محلي' : 'تشغيل سحابي'}</span>
            {openTasks.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={onOpenMissions}
                  className="text-teal-800 hover:underline tabular-nums"
                >
                  {openTasks.length} مهام مفتوحة
                </button>
              </>
            )}
            {pendingApprovals.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={onOpenMissions}
                  className="font-medium text-amber-700 hover:underline tabular-nums"
                >
                  {pendingApprovals.length} بانتظار موافقتك
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg bg-slate-100 p-1 text-xs">
            <button
              type="button"
              onClick={() => onChangeAutonomousMode('auto')}
              className={`rounded-md px-3 py-1.5 font-medium transition-colors whitespace-nowrap shrink-0 ${
                autonomousMode === 'auto'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              تلقائي بالكامل
            </button>
            <button
              type="button"
              onClick={() => onChangeAutonomousMode('assist')}
              className={`rounded-md px-3 py-1.5 font-medium transition-colors whitespace-nowrap shrink-0 ${
                autonomousMode === 'assist'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              رد مباشر
            </button>
          </div>

          <button
            type="button"
            onClick={() => setVoiceOutputEnabled((v) => !v)}
            aria-pressed={voiceOutputEnabled}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              voiceOutputEnabled
                ? 'border-teal-700 bg-teal-700 text-white'
                : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {voiceOutputEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            {voiceOutputEnabled ? 'الصوت مفعّل' : 'رد صوتي'}
          </button>
        </div>
      </div>

      {/* Conversation feed */}
      {orderedHistory.length === 0 ? (
        <section className="rounded-xl border border-slate-200 bg-white p-8 space-y-6">
          <div className="space-y-1.5">
            <h2 className="text-lg font-semibold text-slate-900">أهلاً بك. بماذا أبدأ الآن؟</h2>
            <p className="text-sm text-slate-600">
              اكتب هدفك مباشرة وسيقوم جارفِس بتقسيم المهمة، فحص الملفات والبيانات، وتنفيذ الخطوات تلقائياً.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {STARTER_PROMPTS.map((starter) => (
              <button
                key={starter}
                type="button"
                disabled={running}
                onClick={() => void runAndMaybeSpeak(starter)}
                className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-right text-xs font-medium leading-relaxed text-slate-800 transition-colors hover:border-teal-700/40 hover:bg-teal-50/40 disabled:opacity-50"
              >
                {starter}
              </button>
            ))}
          </div>

          {directives.length > 0 && (
            <div className="border-t border-slate-100 pt-4">
              <div className="mb-2.5 text-xs font-medium text-slate-500">مهام سريعة جاهزة</div>
              <div className="flex flex-wrap gap-2">
                {directives.slice(0, 3).map((dir) => (
                  <button
                    key={dir.id}
                    type="button"
                    disabled={running}
                    onClick={() => void runAndMaybeSpeak(dir.prompt, dir.id)}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                  >
                    {dir.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      ) : (
        <div className="space-y-4">
          {orderedHistory.map((item) => (
            <article key={item.id} className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
              {/* User message */}
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                <p className="text-sm font-semibold text-slate-900">{item.prompt}</p>
                <span className="shrink-0 text-xs text-slate-400 tabular-nums" dir="ltr">
                  {new Date(item.createdAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>

              {/* Assistant reply */}
              {item.error ? (
                <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0 break-words">{item.error}</span>
                </div>
              ) : (
                <MarkdownReply content={item.reply} />
              )}

              {/* Compact footer: listen + optional collapsible steps */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-3 text-xs text-slate-500">
                  {!item.error && (
                    <button
                      type="button"
                      onClick={() => void speakText(item.id, item.reply)}
                      disabled={speakingId === item.id}
                      className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      {speakingId === item.id ? 'يتحدث...' : 'استماع'}
                    </button>
                  )}
                  {item.steps.length > 0 && (
                    <span className="tabular-nums">نفّذ {item.steps.length} خطوات تلقائياً</span>
                  )}
                </div>
              </div>

              {item.steps.length > 0 && (
                <details className="border-t border-slate-100 pt-2.5">
                  <summary className="cursor-pointer text-xs font-medium text-slate-500 hover:text-slate-800">
                    عرض تفاصيل الخطوات المنفذة ({item.steps.length})
                  </summary>
                  <div className="mt-2.5 space-y-2">
                    {item.steps.map((step, idx) => (
                      <div
                        key={`${item.id}-${idx}`}
                        className="flex items-center justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2 text-xs"
                      >
                        <span className="flex min-w-0 items-center gap-2 font-mono text-slate-800" dir="ltr">
                          {step.status === 'ok' ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                          ) : (
                            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-600" />
                          )}
                          <span className="truncate">{step.tool}</span>
                        </span>
                        <span className="shrink-0 text-slate-500 tabular-nums" dir="ltr">
                          {step.durationMs}ms
                        </span>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </article>
          ))}
        </div>
      )}

      {/* Simple clean command composer */}
      <form onSubmit={handleSubmit} className="rounded-xl border border-slate-200 bg-white p-3.5">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <label htmlFor="ai-command-input" className="sr-only">
            أمر أو سؤال للمساعد
          </label>
          <input
            id="ai-command-input"
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="اطلب أي شيء من جارفِس..."
            className="flex-1 bg-transparent px-2 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleMic}
              aria-label={listening ? 'إيقاف الصوت' : 'أمر صوتي'}
              className={`inline-flex items-center justify-center rounded-lg border p-2.5 transition-colors ${
                listening
                  ? 'border-red-600 bg-red-50 text-red-700'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
            <button
              type="submit"
              disabled={running || !prompt.trim()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
              {running ? 'ينفّذ...' : 'إرسال'}
            </button>
          </div>
        </div>

        {voiceFeedback && (
          <p className="mt-2 px-2 text-xs text-amber-800" role="status">
            {voiceFeedback}
          </p>
        )}
      </form>
    </div>
  );
}
