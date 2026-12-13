import { FunctionDeclaration, GoogleGenAI, Type } from '@google/genai';
import { callDbBridge, callPythonMcpTool } from './pythonBridge';
import { isLocalOnlyBuild, resolveBuildMode, sanitizeAuditMetadata } from './security';
import {
  READ_ONLY_CAPABILITIES,
  classifyTerminalCommand,
  normalizeWorkspacePath,
  type CapabilityId,
} from '../lib/mcp-policy';

export interface ToolTraceStep {
  tool: string;
  args: Record<string, unknown>;
  status: 'ok' | 'error';
  resultPreview: string;
  durationMs: number;
}

export interface AiBrainResult {
  reply: string;
  model: string;
  steps: ToolTraceStep[];
}

export class MissingApiKeyError extends Error {
  readonly statusCode = 503;
  readonly code = 'GEMINI_API_KEY_MISSING';

  constructor(message = 'GEMINI_API_KEY is not configured on the server.') {
    super(message);
    this.name = 'MissingApiKeyError';
  }
}

export function getVerifiedGeminiModels(env: NodeJS.ProcessEnv = process.env) {
  return {
    primary: (env.GEMINI_MODEL || '').trim() || 'gemini-4-hydrogen',
    fallback: (env.GEMINI_FALLBACK_MODEL || '').trim() || 'gemini-3.5-flash-lite',
    tts: (env.GEMINI_TTS_MODEL || '').trim() || 'gemini-3.8-flash-lite-tts',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/models',
  };
}

const READ_ONLY_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'fs_list_dir',
    description: 'List files and directories inside the project workspace.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative directory path, empty string for workspace root.' },
      },
    },
  },
  {
    name: 'fs_read_file',
    description: 'Read a file from the project workspace.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative path to the file.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'db_list_tables',
    description: 'Inspect SQLite database tables, columns, and row counts.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        includeRowCounts: { type: Type.BOOLEAN, description: 'Include row counts for each table.' },
      },
    },
  },
  {
    name: 'db_preview_table',
    description: 'Preview read-only rows from a validated SQLite table name.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        table: { type: Type.STRING, description: 'Exact SQLite table name.' },
        limit: { type: Type.INTEGER, description: 'Max rows to preview (default 50).' },
      },
      required: ['table'],
    },
  },
  {
    name: 'service_list',
    description: 'List SQLite service registry metadata records (database records only).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filter: { type: Type.STRING, description: 'Optional status filter.' },
      },
    },
  },
  {
    name: 'logs_tail',
    description: 'Get recent system and audit logs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: { type: Type.INTEGER, description: 'Number of log lines to fetch.' },
      },
    },
  },
  {
    name: 'system_metrics',
    description: 'Get live CPU, RAM, disk, OS, Python version, and uptime telemetry.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        detail: { type: Type.STRING, description: 'Metrics detail level.' },
      },
    },
  },
  {
    name: 'system_processes',
    description: 'Inspect top running computer OS processes with PID, state, and memory consumption.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: { type: Type.INTEGER, description: 'Max number of processes to inspect.' },
      },
    },
  },
  {
    name: 'memory_remember',
    description: 'Save a persistent preference, rule, or fact into JARVIS long-term SQLite memory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        key: { type: Type.STRING, description: 'Short identifier key for the remembered fact.' },
        value: { type: Type.STRING, description: 'Detailed value or preference to remember.' },
      },
      required: ['key', 'value'],
    },
  },
  {
    name: 'memory_recall',
    description: 'Recall saved long-term facts and preferences from JARVIS memory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        accountEmail: { type: Type.STRING, description: 'Operator email.' },
      },
    },
  },
  {
    name: 'memory_delete',
    description: 'Delete an outdated or incorrect remembered fact by key.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        key: { type: Type.STRING, description: 'Key to delete from memory.' },
      },
      required: ['key'],
    },
  },
  {
    name: 'task_plan_mission',
    description: 'Break a complex multi-step user goal into tracked mission steps in SQLite so they can be executed autonomously.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        missionTitle: { type: Type.STRING, description: 'Clear mission name.' },
        steps: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Ordered concrete action steps.',
        },
        project: { type: Type.STRING, description: 'Project category name.' },
      },
      required: ['missionTitle', 'steps'],
    },
  },
  {
    name: 'task_add',
    description: 'Create a single tracked autonomous task in SQLite.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Task title.' },
        description: { type: Type.STRING, description: 'Task details.' },
        priority: { type: Type.STRING, description: 'low, normal, high, or urgent.' },
      },
      required: ['title'],
    },
  },
  {
    name: 'task_list',
    description: 'List tracked tasks and missions (todo or done).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        status: { type: Type.STRING, description: 'Filter: todo, done, or empty for all.' },
        limit: { type: Type.INTEGER, description: 'Max tasks to return.' },
      },
    },
  },
  {
    name: 'task_complete',
    description: 'Mark an autonomous task as completed with a concise outcome note.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        taskId: { type: Type.INTEGER, description: 'Numeric task ID.' },
        outcomeNote: { type: Type.STRING, description: 'Summary of what was achieved.' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'session_checkpoint_save',
    description: 'Save a resumable autonomous checkpoint summarizing current progress and exact next step.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Checkpoint title.' },
        summary: { type: Type.STRING, description: 'What has been completed so far.' },
        nextStep: { type: Type.STRING, description: 'Exact next action to resume.' },
      },
      required: ['title', 'summary', 'nextStep'],
    },
  },
  {
    name: 'session_checkpoint_get',
    description: 'Read saved session checkpoints.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        status: { type: Type.STRING, description: 'pending, acked, or empty.' },
        limit: { type: Type.INTEGER, description: 'Max checkpoints to return.' },
      },
    },
  },
  {
    name: 'session_checkpoint_ack',
    description: 'Acknowledge a checkpoint once resumed or resolved.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        checkpointId: { type: Type.STRING, description: 'Checkpoint ID (e.g. chk_...).' },
      },
      required: ['checkpointId'],
    },
  },
  {
    name: 'lesson_add',
    description: 'Record a reusable engineering or operational lesson learned for future autonomous tasks.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Short lesson title.' },
        lesson: { type: Type.STRING, description: 'What was learned and how to apply it.' },
        category: { type: Type.STRING, description: 'Category such as engineering or operations.' },
      },
      required: ['title', 'lesson'],
    },
  },
  {
    name: 'lesson_list',
    description: 'Recall recorded lessons learned.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: { type: Type.INTEGER, description: 'Max lessons to retrieve.' },
      },
    },
  },
  {
    name: 'approval_request',
    description: 'Queue a human-in-the-loop approval request when an action requires explicit operator permission or confirmation.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        domain: { type: Type.STRING, description: 'Domain such as files, terminal, services, or business.' },
        action: { type: Type.STRING, description: 'Action identifier.' },
        summary: { type: Type.STRING, description: 'Clear Arabic/English explanation of why approval is requested.' },
        riskLevel: { type: Type.STRING, description: 'read, write, or destructive.' },
      },
      required: ['domain', 'action', 'summary'],
    },
  },
  {
    name: 'approval_list',
    description: 'List pending or decided operator approval requests.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        status: { type: Type.STRING, description: 'pending, approved, rejected, or empty.' },
        limit: { type: Type.INTEGER, description: 'Max rows.' },
      },
    },
  },
  {
    name: 'daily_summary_radar',
    description: 'Get a unified autonomous radar summary of tasks, approvals, checkpoints, and lessons.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        accountEmail: { type: Type.STRING, description: 'Operator email.' },
      },
    },
  },
  {
    name: 'jarvis_diagnostic',
    description: 'Run a full read-only JARVIS diagnostic across radar summary, SQLite service registry, and database tables.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        accountEmail: { type: Type.STRING, description: 'Operator email.' },
      },
    },
  },
  {
    name: 'account_open',
    description: 'Open or switch an operator account with read-only capabilities by default.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Display name of the operator.' },
        email: { type: Type.STRING, description: 'Email or handle.' },
      },
      required: ['email'],
    },
  },
];

const FILES_WRITE_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'fs_write_file',
    description: 'Write or create a file inside the project workspace (requires files_write approval).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative path to save.' },
        content: { type: Type.STRING, description: 'UTF-8 file contents.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'device_fs_move',
    description: 'Move or rename a file or directory inside the project workspace (requires files_write approval).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        sourcePath: { type: Type.STRING, description: 'Current relative path.' },
        destinationPath: { type: Type.STRING, description: 'Target relative path.' },
      },
      required: ['sourcePath', 'destinationPath'],
    },
  },
  {
    name: 'fs_delete_path',
    description: 'Delete a file or subdirectory inside the workspace (requires files_write approval).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative path to delete.' },
      },
      required: ['path'],
    },
  },
];

const SERVICE_REGISTRY_DECLARATION: FunctionDeclaration = {
  name: 'service_registry_update',
  description: 'Update a service status record in the SQLite registry database only (registry-only metadata; does not control host OS services; requires services_admin approval).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      serviceId: { type: Type.STRING, description: 'ID of the service.' },
      action: { type: Type.STRING, description: 'One of start, stop, restart.' },
    },
    required: ['serviceId', 'action'],
  },
};

const LOCAL_TERMINAL_DECLARATION: FunctionDeclaration = {
  name: 'terminal_execute',
  description: 'Local-only shell command execution (available only in local-only builds with MCP_ENABLE_LOCAL_EXEC=true and terminal_exec approval).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      command: { type: Type.STRING, description: 'Shell command to execute.' },
    },
    required: ['command'],
  },
};

const LOCAL_DB_QUERY_DECLARATION: FunctionDeclaration = {
  name: 'db_query',
  description: 'Local-only SQL query execution (available only in local-only builds with MCP_ENABLE_LOCAL_EXEC=true and db_write approval).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      sql: { type: Type.STRING, description: 'SQL query or statement.' },
    },
    required: ['sql'],
  },
};

function getAllowedDeclarations(capabilities: CapabilityId[], localExecEnabled: boolean): FunctionDeclaration[] {
  const decls = [...READ_ONLY_DECLARATIONS];
  if (capabilities.includes('files_write')) {
    decls.push(...FILES_WRITE_DECLARATIONS);
  }
  if (capabilities.includes('services_admin')) {
    decls.push(SERVICE_REGISTRY_DECLARATION);
  }
  if (localExecEnabled && capabilities.includes('terminal_exec')) {
    decls.push(LOCAL_TERMINAL_DECLARATION);
  }
  if (localExecEnabled && capabilities.includes('db_write')) {
    decls.push(LOCAL_DB_QUERY_DECLARATION);
  }
  return decls;
}

async function executeValidatedTool(
  name: string,
  rawArgs: Record<string, unknown>,
  accountEmail: string,
  capabilities: CapabilityId[],
  localExecEnabled: boolean,
): Promise<unknown> {
  if (name === 'fs_list_dir' || name === 'fs_read_file') {
    if (!capabilities.includes('files_read')) {
      throw new Error('الحساب الحالي لا يملك صلاحية قراءة الملفات.');
    }
    const p = normalizeWorkspacePath(String(rawArgs.path ?? ''));
    return callPythonMcpTool(name, { ...rawArgs, path: p });
  }
  if (name === 'fs_write_file' || name === 'fs_delete_path') {
    if (!capabilities.includes('files_write')) {
      throw new Error('صلاحية تعديل الملفات غير معتمدة لهذا الحساب (يتطلب موافقة صريحة).');
    }
    const p = normalizeWorkspacePath(String(rawArgs.path ?? ''));
    return callPythonMcpTool(name, { ...rawArgs, path: p });
  }
  if (name === 'device_fs_move') {
    if (!capabilities.includes('files_write')) {
      throw new Error('صلاحية نقل أو تعديل الملفات غير معتمدة لهذا الحساب.');
    }
    const src = normalizeWorkspacePath(String(rawArgs.sourcePath ?? ''));
    const dst = normalizeWorkspacePath(String(rawArgs.destinationPath ?? ''));
    return callPythonMcpTool(name, { sourcePath: src, destinationPath: dst });
  }
  if (name === 'terminal_execute') {
    if (!localExecEnabled) {
      throw new Error('تنفيذ الأوامر الطرفية محذوف في البناء السحابي ومتاح محلياً فقط.');
    }
    if (!capabilities.includes('terminal_exec')) {
      throw new Error('صلاحية تنفيذ الأوامر الطرفية غير معتمدة لهذا الحساب.');
    }
    const command = String(rawArgs.command ?? '');
    if (classifyTerminalCommand(command) === 'blocked') {
      throw new Error(`تم حظر الأمر الخطير لحماية النظام: ${command}`);
    }
    return callPythonMcpTool(name, { command });
  }
  if (name === 'db_query') {
    if (!localExecEnabled) {
      throw new Error('تنفيذ SQL الخام محذوف في البناء السحابي؛ استخدم معاينة الجداول db_preview_table.');
    }
    if (!capabilities.includes('db_write')) {
      throw new Error('صلاحية SQL غير معتمدة لهذا الحساب.');
    }
    return callPythonMcpTool(name, rawArgs);
  }
  if (name === 'service_registry_update') {
    if (!capabilities.includes('services_admin')) {
      throw new Error('صلاحية تحديث سجل الخدمات غير معتمدة لهذا الحساب.');
    }
    return callPythonMcpTool(name, rawArgs);
  }
  if (
    name === 'memory_remember' ||
    name === 'memory_recall' ||
    name === 'memory_delete' ||
    name === 'daily_summary_radar' ||
    name === 'jarvis_diagnostic'
  ) {
    return callPythonMcpTool(name, { ...rawArgs, accountEmail });
  }
  if (name === 'approval_request') {
    return callPythonMcpTool(name, { ...rawArgs, requestedBy: accountEmail });
  }
  return callPythonMcpTool(name, rawArgs);
}

export async function runAiBrainCommand(
  prompt: string,
  accountEmail: string,
  accountName?: string,
  autonomousMode: 'auto' | 'assist' = 'auto',
): Promise<AiBrainResult> {
  if (resolveBuildMode(process.env) === 'public') {
    throw new Error('نواة الذكاء الاصطناعي التفاعلية غير متاحة في البناء العام للقراءة فقط (public read-only build).');
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new MissingApiKeyError('GEMINI_API_KEY is not configured on the server.');
  }

  const models = getVerifiedGeminiModels(process.env);
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const localExecEnabled = isLocalOnlyBuild(process.env);

  const [accountRes, factsRes, turnsRes, radarRes] = await Promise.all([
    callDbBridge<{ account: { capabilities?: CapabilityId[]; approvalStatus?: string } | null }>('get_account', {
      email: accountEmail,
    }).catch(() => ({ account: null })),
    callDbBridge<{ memories: Array<{ memory_key: string; memory_value: string }> }>('get_memories', {
      accountEmail,
      kind: 'fact',
      limit: 15,
    }).catch(() => ({ memories: [] })),
    callDbBridge<{ memories: Array<{ memory_key: string; memory_value: string }> }>('get_memories', {
      accountEmail,
      kind: 'turn',
      limit: 6,
    }).catch(() => ({ memories: [] })),
    callDbBridge<{
      tasks?: Array<{ id: number; title: string; status: string; priority: string }>;
      approvals?: Array<{ id: string; summary: string; status: string }>;
      checkpoints?: Array<{ id: string; title: string; next_step: string; status: string }>;
      lessons?: Array<{ title: string; lesson: string }>;
    }>('radar', { accountEmail }).catch((): {
      tasks?: Array<{ id: number; title: string; status: string; priority: string }>;
      approvals?: Array<{ id: string; summary: string; status: string }>;
      checkpoints?: Array<{ id: string; title: string; next_step: string; status: string }>;
      lessons?: Array<{ title: string; lesson: string }>;
    } => ({})),
  ]);

  const capabilities: CapabilityId[] =
    accountRes.account?.capabilities && accountRes.account.capabilities.length > 0
      ? accountRes.account.capabilities
      : [...READ_ONLY_CAPABILITIES];

  const allowedDeclarations = getAllowedDeclarations(capabilities, localExecEnabled);

  const factsSummary =
    factsRes.memories.length > 0
      ? factsRes.memories.map((m) => `- ${m.memory_key}: ${m.memory_value}`).join('\n')
      : 'لا توجد حقائق محفوظة بعد لهذا الحساب.';

  const recentTurns = [...turnsRes.memories].reverse();
  const historySummary =
    recentTurns.length > 0
      ? recentTurns
          .map((m) => `${m.memory_key === 'prompt' ? 'المشغّل' : 'جارفِس'}: ${m.memory_value}`)
          .join('\n')
      : 'لا يوجد سجل محادثة سابق.';

  const openTasks = (radarRes.tasks || []).filter((t) => t.status !== 'done').slice(0, 8);
  const pendingApprovals = (radarRes.approvals || []).filter((a) => a.status === 'pending').slice(0, 5);
  const pendingCheckpoints = (radarRes.checkpoints || []).filter((c) => c.status === 'pending').slice(0, 3);
  const recentLessons = (radarRes.lessons || []).slice(0, 5);

  const autonomousContext = [
    openTasks.length > 0
      ? `المهام المفتوحة حالياً:\n${openTasks.map((t) => `- [#${t.id}] (${t.priority}) ${t.title}`).join('\n')}`
      : 'لا توجد مهام مفتوحة حالياً.',
    pendingApprovals.length > 0
      ? `طلبات موافقة معلّقة:\n${pendingApprovals.map((a) => `- [${a.id}] ${a.summary}`).join('\n')}`
      : '',
    pendingCheckpoints.length > 0
      ? `نقاط استئناف نشطة:\n${pendingCheckpoints.map((c) => `- [${c.id}] ${c.title} -> الخطوة التالية: ${c.next_step}`).join('\n')}`
      : '',
    recentLessons.length > 0
      ? `دروس مستفادة سابقة:\n${recentLessons.map((l) => `- ${l.title}: ${l.lesson}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  let activeModel = models.primary;
  const operatorLabel = accountName ? `${accountName} (${accountEmail})` : accountEmail;
  const modeLabel = localExecEnabled
    ? 'الوضع المحلي (Local-Only Exec Active)'
    : 'البناء السحابي الآمن (بدون Shell/SQL خام)';

  const autonomyDirective =
    autonomousMode === 'auto'
      ? `أسلوب العمل: **مساعد مستقل بالكامل (Full Autonomous Agent)**.
- عندما يطلب المشغّل هدفاً مركباً أو تحليلاً أو سلسلة إجراءات: خطّط تلقائياً باستخدام \`task_plan_mission\` أو \`task_add\`، ثم نفّذ جميع الخطوات المتاحة عبر أدواتك خطوة تلو الأخرى دون أن تتوقف لتسأل عن كل خطوة فرعية، ثم أغلق المهام المكتملة عبر \`task_complete\`، واحفظ نقطة استئناف (\`session_checkpoint_save\`) إذا بقي عمل مستقبلي، وسجّل أي درس مهم عبر \`lesson_add\`.
- إذا واجهت قيد صلاحية أو إجراءً حساساً يتطلب اعتماد المشغّل، أنشئ طلب موافقة واضحاً عبر \`approval_request\` وأبلغ المشغّل أنه جاهز للاعتماد بنقرة واحدة في تبويب المهام والموافقات.`
      : `أسلوب العمل: **وضع المساعدة التفاعلي (Assist Mode)** — نفّذ الاستعلامات والأدوات المطلوبة مباشرة وبوضوح مع الاستعانة بالذاكرة عند الحاجة.`;

  const systemInstruction = `أنت نظام جارفِس (J.A.R.V.I.S) — المساعد الذكي المستقل لمنصة MCP Core Python.
أسلوبك: واضح، عملي، حازم بلطف، ومباشر بالعربية الفصحى السلسة دون تعقيد أو حشو. خاطب المشغّل (${operatorLabel}).
وضع التشغيل الحالي: ${modeLabel}.
الصلاحيات المعتمدة للحساب الحالي: ${capabilities.join(', ')}.

${autonomyDirective}

الذاكرة الدائمة للحساب:
${factsSummary}

السياق التشغيلي الحي (المهام / الموافقات / الدروس):
${autonomousContext}

مقتطف آخر محادثة:
${historySummary}

التزامات أمان ودقة صارمة:
- إذا طلب المستخدم تعديل ملف أو تنفيذ أمر غير متاح ضمن صلاحياته الحالية، وضّح له باختصار أن الصلاحية غير مفعّلة أو محذوفة سحابياً، ويمكنك اقتراح رفع طلب موافقة عبر \`approval_request\` أو تفعيل الصلاحيات من نافذة الحساب.
- \`service_registry_update\` تعدّل سجلات قاعدة البيانات SQLite فقط ولا تدير خدمات نظام التشغيل.
- تذكّر أي تفضيل أو قاعدة يذكرها المستخدم تلقائياً باستخدام \`memory_remember\`.
- لا تخترع أي أرقام أو ملفات أو نتائج؛ استند حصراً إلى النتائج الفعلية الراجعة من أدوات Python MCP.`;

  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [
    { role: 'user', parts: [{ text: prompt }] },
  ];

  const steps: ToolTraceStep[] = [];
  let finalReply = '';

  const generateWithRetry = async () => {
    const modelsToTry = Array.from(new Set([activeModel, models.fallback]));
    let lastError: unknown;
    for (const candidateModel of modelsToTry) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const res = await ai.models.generateContent({
            model: candidateModel,
            contents,
            config: {
              systemInstruction,
              tools: [{ functionDeclarations: allowedDeclarations }],
            },
          });
          activeModel = candidateModel;
          return res;
        } catch (err) {
          lastError = err;
          const msg = err instanceof Error ? err.message : String(err);
          const isQuota = msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('quota');
          const isTransient = msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('high demand');
          if (isQuota) {
            break;
          }
          if (!isTransient) {
            throw err;
          }
          await new Promise((resolve) => setTimeout(resolve, 900 * (attempt + 1)));
        }
      }
    }
    const errText = lastError instanceof Error ? lastError.message : String(lastError);
    if (errText.includes('429') || errText.includes('RESOURCE_EXHAUSTED') || errText.includes('quota')) {
      throw new Error('تم استنفاد حصة الطلبات المجانية الحالية لمزوّد Gemini API (429). يمكنك الانتظار قليلاً أو ترقية المفتاح عبر لوحة Settings > Secrets.');
    }
    if (errText.includes('503') || errText.includes('UNAVAILABLE')) {
      throw new Error('نموذج الذكاء الاصطناعي يشهد ضغطاً مؤقتاً حالياً (503). يرجى إعادة المحاولة بعد بضع ثوانٍ.');
    }
    throw lastError;
  };

  const maxTurns = autonomousMode === 'auto' ? 12 : 6;
  for (let turn = 0; turn < maxTurns; turn += 1) {
    const response = await generateWithRetry();

    const candidateContent = response.candidates?.[0]?.content;
    if (candidateContent) {
      contents.push(candidateContent as unknown as { role: string; parts: Array<Record<string, unknown>> });
    }

    const calls = response.functionCalls;
    if (!calls || calls.length === 0) {
      finalReply = (response.text ?? '').trim();
      break;
    }

    const responseParts: Array<Record<string, unknown>> = [];
    for (const call of calls) {
      const toolName = call.name || 'unknown';
      const toolArgs = (call.args as Record<string, unknown>) || {};
      const safeArgs = sanitizeAuditMetadata(toolArgs);
      const started = Date.now();
      try {
        const result = await executeValidatedTool(
          toolName,
          toolArgs,
          accountEmail,
          capabilities,
          localExecEnabled,
        );
        const serialized = JSON.stringify(result, null, 2);
        steps.push({
          tool: toolName,
          args: safeArgs,
          status: 'ok',
          resultPreview: serialized.slice(0, 1200),
          durationMs: Date.now() - started,
        });
        await callDbBridge('audit_log', {
          level: 'INFO',
          source: 'ai-brain',
          accountEmail,
          action: `AI_TOOL_${toolName.toUpperCase()}`,
          detail: `status=ok keys=${Object.keys(safeArgs).join(',') || 'none'}`,
        }).catch(() => undefined);

        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolName,
            response: { result },
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        steps.push({
          tool: toolName,
          args: safeArgs,
          status: 'error',
          resultPreview: message,
          durationMs: Date.now() - started,
        });
        await callDbBridge('audit_log', {
          level: 'WARN',
          source: 'ai-brain',
          accountEmail,
          action: `AI_TOOL_${toolName.toUpperCase()}_DENIED`,
          detail: `status=error keys=${Object.keys(safeArgs).join(',') || 'none'}`,
        }).catch(() => undefined);

        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolName,
            response: { error: message },
          },
        });
      }
    }

    contents.push({
      role: 'user',
      parts: responseParts,
    });
  }

  const replyText = finalReply || 'تم تنفيذ المهام والأوامر المطلوبة عبر أدوات جارفِس بنجاح.';

  await callDbBridge('save_memory', {
    accountEmail,
    kind: 'turn',
    key: 'prompt',
    value: prompt.slice(0, 400),
  }).catch(() => undefined);
  await callDbBridge('save_memory', {
    accountEmail,
    kind: 'turn',
    key: 'jarvis',
    value: replyText.slice(0, 600),
  }).catch(() => undefined);

  return {
    reply: replyText,
    model: activeModel,
    steps,
  };
}

export async function speakJarvisReply(text: string): Promise<{ audioBase64: string; mimeType: string }> {
  if (resolveBuildMode(process.env) === 'public') {
    throw new Error('التوليد الصوتي غير متاح في البناء العام للقراءة فقط.');
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new MissingApiKeyError('GEMINI_API_KEY is not configured on the server.');
  }

  const models = getVerifiedGeminiModels(process.env);
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*`|_>-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 650);

  if (!plain) {
    throw new Error('No speakable text provided');
  }

  const ttsAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const response = await ttsAi.models.generateContent({
    model: models.tts,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: plain,
            speechMetadata: {
              style: 'Calm, confident, executive AI assistant similar to JARVIS',
            },
          },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: 'Charon' },
        },
      },
    },
  });

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) {
    throw new Error('TTS model did not return audio data');
  }

  return {
    audioBase64: base64Audio,
    mimeType: 'audio/wav',
  };
}
