import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  buildCloudZipBuffer,
  callDbBridge,
  callPythonJsonRpc,
  callPythonMcpTool,
} from './pythonBridge';
import {
  MissingApiKeyError,
  getVerifiedGeminiModels,
  runAiBrainCommand,
  speakJarvisReply,
} from './aiBrain';
import {
  createRateLimiter,
  isLocalOnlyBuild,
  isLoopbackHost,
  requireBearerAuthMiddleware,
  resolveAcceptedTokens,
  resolveBuildMode,
  resolveCloudToken,
} from './security';
import { schemas, validateBody, validateQuery } from './validation';
import {
  READ_ONLY_CAPABILITIES,
  buildActiveAccountRecord,
  classifyTerminalCommand,
  normalizeWorkspacePath,
  type BuildMode,
  type CapabilityId,
} from '../lib/mcp-policy';

export interface DaemonInfo {
  running: boolean;
  pid: number | null;
  port: number;
  host: string;
  startedAt: string | null;
}

export interface CreateMcpAppOptions {
  buildMode?: BuildMode;
  localExecEnabled?: boolean;
  host?: string;
  cloudToken?: string;
  daemonHost?: string;
  daemonPort?: number;
  aiRateLimitMax?: number;
  mcpRateLimitMax?: number;
  apiRateLimitMax?: number;
  getDaemonInfo?: () => DaemonInfo;
  startDaemon?: () => DaemonInfo;
  stopDaemon?: () => DaemonInfo;
}

export interface ExtractedRoute {
  method: string;
  path: string;
}

function parseRouterMountPrefix(regexp: RegExp | undefined): string {
  if (!regexp) return '';
  const src = regexp.source;
  if (src === '^\\/?$' || src === '^\\/?(?=\\/|$)') return '';
  const cleaned = src
    .replace(/^\^/, '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(/\(\?=\\\/\|\$\)$/, '')
    .replace(/\\\//g, '/')
    .replace(/\$$/, '');
  if (!cleaned || cleaned.includes('(') || cleaned.includes('*')) return '';
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

export function extractExpressRoutes(app: Express): ExtractedRoute[] {
  const routes: ExtractedRoute[] = [];
  const router = (app as unknown as { _router?: { stack?: Array<Record<string, unknown>> } })._router;
  if (!router?.stack) return routes;

  const walk = (stack: Array<Record<string, unknown>>, prefix: string) => {
    for (const layer of stack) {
      const route = layer.route as { path?: string; methods?: Record<string, boolean> } | undefined;
      if (route && typeof route.path === 'string' && route.methods) {
        const fullPath = `${prefix}${route.path}`.replace(/\/+/g, '/');
        for (const [method, enabled] of Object.entries(route.methods)) {
          if (enabled) {
            routes.push({ method: method.toUpperCase(), path: fullPath });
          }
        }
      } else if (layer.name === 'router' && layer.handle) {
        const handle = layer.handle as { stack?: Array<Record<string, unknown>> };
        const subPrefix = parseRouterMountPrefix(layer.regexp as RegExp | undefined);
        if (Array.isArray(handle.stack)) {
          walk(handle.stack, `${prefix}${subPrefix}`);
        }
      }
    }
  };

  walk(router.stack, '');
  return routes;
}

function resolveRequestAccountEmail(req: Request): string {
  const headerEmail = req.header('x-account-email');
  const bodyEmail = (req.body as { accountEmail?: string } | undefined)?.accountEmail;
  const queryEmail = typeof req.query.accountEmail === 'string' ? req.query.accountEmail : undefined;
  return (headerEmail || bodyEmail || queryEmail || 'admin@mcp-core.local').trim().toLowerCase();
}

function requireCapability(cap: CapabilityId) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const email = resolveRequestAccountEmail(req);
      const data = await callDbBridge<{ account: { capabilities?: CapabilityId[] } | null }>('get_account', { email });
      const caps = data.account?.capabilities ?? [...READ_ONLY_CAPABILITIES];
      if (!caps.includes(cap)) {
        res.status(403).json({
          ok: false,
          error: `الحساب (${email}) يعمل بوضع مقيد ولا يملك صلاحية (${cap}). يرجى اعتماد الصلاحية صراحةً من إدارة الحسابات.`,
        });
        return;
      }
      next();
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  };
}

export function createMcpApp(options: CreateMcpAppOptions = {}): Express {
  const buildMode = options.buildMode ?? resolveBuildMode(process.env);
  const localExecEnabled = options.localExecEnabled ?? (buildMode === 'local' && isLocalOnlyBuild(process.env));
  const appHost = options.host ?? process.env.HOST ?? '127.0.0.1';
  const daemonHost = options.daemonHost ?? process.env.DAEMON_HOST ?? '127.0.0.1';
  const daemonPort = options.daemonPort ?? Number(process.env.DAEMON_PORT || 8765);
  const primaryToken =
    options.cloudToken !== undefined ? options.cloudToken : resolveCloudToken(process.env);

  const apiAuthRequired =
    buildMode !== 'local' || !isLoopbackHost(appHost) || Boolean((process.env.MCP_CLOUD_TOKEN || '').trim());

  const getTokens = () => resolveAcceptedTokens(primaryToken, process.env);

  const mcpBearerAuth = requireBearerAuthMiddleware(getTokens, () => true);
  const apiBearerAuth = requireBearerAuthMiddleware(getTokens, () => apiAuthRequired);

  const apiRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: options.apiRateLimitMax ?? 120,
    keyPrefix: 'api',
  });
  const aiRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: options.aiRateLimitMax ?? 20,
    keyPrefix: 'ai',
  });
  const mcpRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: options.mcpRateLimitMax ?? 60,
    keyPrefix: 'mcp',
    jsonRpcError: true,
  });

  const blockInPublicMode = (_req: Request, res: Response, next: NextFunction): void => {
    if (buildMode === 'public') {
      res.status(403).json({
        ok: false,
        error: 'هذا الإجراء معطّل في البناء العام للقراءة فقط (public read-only build).',
      });
      return;
    }
    next();
  };

  const enforceJsonSizeLimit = (maxBytes: number) => (req: Request, res: Response, next: NextFunction): void => {
    const contentLength = Number(req.header('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      res.status(413).json({
        ok: false,
        error: `حجم الطلب يتجاوز الحد الأقصى المسموح به (${maxBytes} bytes).`,
      });
      return;
    }
    if (req.body && Buffer.byteLength(JSON.stringify(req.body), 'utf8') > maxBytes) {
      res.status(413).json({
        ok: false,
        error: `حجم بيانات JSON يتجاوز الحد الأقصى المسموح به (${maxBytes} bytes).`,
      });
      return;
    }
    next();
  };

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));

  // Handle malformed JSON and body-parser size limit cleanly without stack traces
  app.use((err: Error & { type?: string; status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      res.status(413).json({ ok: false, error: 'Payload too large' });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ ok: false, error: 'Malformed JSON request body' });
      return;
    }
    next(err);
  });

  // Minimal public unauthenticated health check (no secrets, no telemetry, no DB calls)
  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      status: 'ok',
      mode: buildMode,
      authRequired: apiAuthRequired,
    });
  });

  // Authenticated Cloud MCP Protocol Endpoints (always fail-closed 401 without Bearer token)
  app.get('/sse', mcpRateLimiter, mcpBearerAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.write('event: endpoint\ndata: /mcp\n\n');
    const keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, 20000);
    req.on('close', () => clearInterval(keepAlive));
  });

  app.post(
    '/mcp',
    enforceJsonSizeLimit(64 * 1024),
    mcpRateLimiter,
    mcpBearerAuth,
    validateBody(schemas.mcpRpcBody),
    async (req, res) => {
      try {
        const rpcResponse = await callPythonJsonRpc(req.body);
        res.json(rpcResponse);
      } catch (err) {
        res.status(500).json({
          jsonrpc: '2.0',
          id: req.body?.id ?? null,
          error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
        });
      }
    },
  );

  // All /api/* routes share one authenticated, rate-limited router so new routes cannot bypass auth.
  const apiRouter = express.Router();

  apiRouter.get('/health', async (_req, res) => {
    try {
      const metrics = buildMode === 'public' ? null : await callPythonMcpTool('system_metrics');
      res.json({
        ok: true,
        buildMode,
        localExecEnabled,
        authRequiredForMcp: true,
        authRequiredForApi: apiAuthRequired,
        geminiModels: getVerifiedGeminiModels(process.env),
        metrics,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.get('/system/security', (_req, res) => {
    res.json({
      ok: true,
      security: {
        buildMode,
        localExecEnabled,
        authRequiredForMcp: true,
        authRequiredForApi: apiAuthRequired,
        defaultAccountMode: 'read_only',
        serviceControlMode: 'registry_record_only',
        geminiModels: getVerifiedGeminiModels(process.env),
      },
    });
  });

  apiRouter.get('/system/metrics', async (_req, res) => {
    try {
      const metrics = await callPythonMcpTool('system_metrics');
      res.json({ ok: true, metrics });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.get('/accounts', async (_req, res) => {
    try {
      const data = await callDbBridge<{ accounts: unknown[] }>('list_accounts');
      res.json({ ok: true, accounts: data.accounts });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.post('/accounts/open', blockInPublicMode, validateBody(schemas.openAccountBody), async (req, res) => {
    try {
      const { name, email } = req.body as { name: string; email: string };
      const validated = buildActiveAccountRecord({ name, email });
      const data = await callDbBridge<{ account: unknown }>('open_account', {
        name: validated.name,
        email: validated.email,
        role: validated.role,
      });
      res.json({ ok: true, account: data.account });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.post('/accounts/approve', blockInPublicMode, validateBody(schemas.approveAccountBody), async (req, res) => {
    try {
      const { email, capabilities } = req.body as { email: string; capabilities: CapabilityId[] };
      const data = await callDbBridge<{ account: unknown }>('approve_account', {
        email: email.toLowerCase(),
        capabilities,
        approvedBy: 'explicit-operator-ui',
      });
      res.json({ ok: true, account: data.account });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.post('/accounts/revoke', blockInPublicMode, validateBody(schemas.revokeAccountBody), async (req, res) => {
    try {
      const { email } = req.body as { email: string };
      const data = await callDbBridge<{ account: unknown }>('revoke_account', {
        email: email.toLowerCase(),
      });
      res.json({ ok: true, account: data.account });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.get('/files', validateQuery(schemas.filesListQuery), requireCapability('files_read'), async (_req, res) => {
    try {
      const q = res.locals.validatedQuery as { path: string };
      const relPath = normalizeWorkspacePath(q.path);
      const entries = await callPythonMcpTool('fs_list_dir', { path: relPath });
      res.json({ ok: true, path: relPath, entries });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.get('/files/read', validateQuery(schemas.filesReadQuery), requireCapability('files_read'), async (_req, res) => {
    try {
      const q = res.locals.validatedQuery as { path: string };
      const relPath = normalizeWorkspacePath(q.path);
      const file = await callPythonMcpTool('fs_read_file', { path: relPath });
      res.json({ ok: true, file });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.post(
    '/files/write',
    blockInPublicMode,
    validateBody(schemas.filesWriteBody),
    requireCapability('files_write'),
    async (req, res) => {
      try {
        const { path: rawPath, content } = req.body as { path: string; content: string };
        const relPath = normalizeWorkspacePath(rawPath);
        const result = await callPythonMcpTool('fs_write_file', {
          path: relPath,
          content,
        });
        res.json({ ok: true, result });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  apiRouter.delete(
    '/files',
    blockInPublicMode,
    validateQuery(schemas.filesDeleteQuery),
    requireCapability('files_write'),
    async (_req, res) => {
      try {
        const q = res.locals.validatedQuery as { path: string };
        const relPath = normalizeWorkspacePath(q.path);
        const result = await callPythonMcpTool('fs_delete_path', { path: relPath });
        res.json({ ok: true, result });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // Shell execution is removed in cloud/public builds and gated behind MCP_BUILD_MODE=local & MCP_ENABLE_LOCAL_EXEC=true
  apiRouter.post(
    '/terminal/exec',
    blockInPublicMode,
    validateBody(schemas.terminalExecBody),
    requireCapability('terminal_exec'),
    async (req, res) => {
      if (!localExecEnabled) {
        res.status(403).json({
          ok: false,
          error: 'تمت إزالة تنفيذ الأوامر الطرفية من البناء السحابي/العام. يتوفر فقط في التشغيل المحلي الصريح.',
        });
        return;
      }
      try {
        const { command } = req.body as { command: string };
        const risk = classifyTerminalCommand(command);
        if (risk === 'blocked') {
          res.status(403).json({ ok: false, error: 'تم حظر هذا الأمر لحماية سلامة النظام' });
          return;
        }
        const result = await callPythonMcpTool('terminal_execute', { command });
        res.json({ ok: true, risk, result });
      } catch (err) {
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  apiRouter.get('/db/tables', requireCapability('db_read'), async (_req, res) => {
    try {
      const tables = await callPythonMcpTool('db_list_tables');
      res.json({ ok: true, tables });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.get('/db/preview', validateQuery(schemas.dbPreviewQuery), requireCapability('db_read'), async (_req, res) => {
    try {
      const q = res.locals.validatedQuery as { table: string; limit: number };
      const result = await callPythonMcpTool('db_preview_table', { table: q.table, limit: q.limit });
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Raw SQL execution is removed in cloud/public builds and gated behind MCP_BUILD_MODE=local & MCP_ENABLE_LOCAL_EXEC=true
  apiRouter.post(
    '/db/query',
    blockInPublicMode,
    validateBody(schemas.dbQueryBody),
    requireCapability('db_write'),
    async (req, res) => {
      if (!localExecEnabled) {
        res.status(403).json({
          ok: false,
          error: 'تمت إزالة تنفيذ SQL الخام من البناء السحابي/العام؛ استخدم معاينة الجداول الآمنة أو التشغيل المحلي الصريح.',
        });
        return;
      }
      try {
        const { sql } = req.body as { sql: string };
        const result = await callPythonMcpTool('db_query', { sql });
        res.json({ ok: true, result });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  apiRouter.get('/services', async (_req, res) => {
    try {
      const services = await callPythonMcpTool('service_list');
      res.json({ ok: true, recordOnly: true, registryOnly: true, services });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.post(
    '/services/registry',
    blockInPublicMode,
    validateBody(schemas.serviceRegistryBody),
    requireCapability('services_admin'),
    async (req, res) => {
      try {
        const { serviceId, action } = req.body as { serviceId: string; action: 'start' | 'stop' | 'restart' };
        const result = await callPythonMcpTool('service_registry_update', { serviceId, action });
        res.json({ ok: true, recordOnly: true, registryOnly: true, result });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  apiRouter.get('/logs', validateQuery(schemas.logsQuery), requireCapability('logs_audit'), async (_req, res) => {
    try {
      const q = res.locals.validatedQuery as { limit: number };
      const logs = await callPythonMcpTool('logs_tail', { limit: q.limit });
      res.json({ ok: true, logs });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // JARVIS Brain, Memory, Directives, and Voice Synthesis
  apiRouter.get('/ai/directives', async (_req, res) => {
    try {
      const data = await callDbBridge<{ directives: unknown[] }>('list_directives');
      res.json({ ok: true, directives: data.directives });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.get('/ai/memory', validateQuery(schemas.aiMemoryQuery), async (_req, res) => {
    try {
      const q = res.locals.validatedQuery as { accountEmail: string };
      const [facts, turns] = await Promise.all([
        callDbBridge<{ memories: unknown[] }>('get_memories', { accountEmail: q.accountEmail, kind: 'fact', limit: 25 }),
        callDbBridge<{ memories: unknown[] }>('get_memories', { accountEmail: q.accountEmail, kind: 'turn', limit: 20 }),
      ]);
      res.json({ ok: true, facts: facts.memories, turns: turns.memories });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.post('/ai/memory', blockInPublicMode, validateBody(schemas.aiMemoryBody), async (req, res) => {
    try {
      const { accountEmail, key, value } = req.body as { accountEmail?: string; key: string; value: string };
      const data = await callDbBridge<Record<string, unknown>>('save_memory', {
        accountEmail: accountEmail || 'admin@mcp-core.local',
        key,
        value,
        kind: 'fact',
      });
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.delete('/ai/memory', blockInPublicMode, validateQuery(schemas.aiMemoryDeleteQuery), async (_req, res) => {
    try {
      const q = res.locals.validatedQuery as { accountEmail: string; key: string };
      const data = await callDbBridge<Record<string, unknown>>('delete_memory', {
        accountEmail: q.accountEmail,
        key: q.key,
      });
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.get('/autonomous/radar', validateQuery(schemas.aiMemoryQuery), async (_req, res) => {
    try {
      const q = res.locals.validatedQuery as { accountEmail: string };
      const data = await callDbBridge<Record<string, unknown>>('radar', { accountEmail: q.accountEmail });
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.post('/autonomous/tasks', blockInPublicMode, validateBody(schemas.autonomousTaskBody), async (req, res) => {
    try {
      const body = req.body as {
        action: 'add' | 'complete';
        title?: string;
        description?: string;
        priority?: string;
        taskId?: number;
        outcomeNote?: string;
      };
      if (body.action === 'add') {
        if (!body.title) {
          res.status(400).json({ ok: false, error: 'عنوان المهمة مطلوب.' });
          return;
        }
        const data = await callDbBridge<Record<string, unknown>>('add_task', {
          title: body.title,
          description: body.description || '',
          priority: body.priority || 'normal',
        });
        res.json({ ok: true, ...data });
        return;
      }
      if (!body.taskId) {
        res.status(400).json({ ok: false, error: 'معرف المهمة مطلوب للإكمال.' });
        return;
      }
      const data = await callDbBridge<Record<string, unknown>>('complete_task', {
        taskId: body.taskId,
        outcomeNote: body.outcomeNote || 'تم الإكمال عبر لوحة المهام',
      });
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  apiRouter.post(
    '/autonomous/approvals',
    blockInPublicMode,
    validateBody(schemas.autonomousApprovalBody),
    async (req, res) => {
      try {
        const { approvalId, decision, note } = req.body as {
          approvalId: string;
          decision: 'approved' | 'rejected';
          note?: string;
        };
        const decidedBy = resolveRequestAccountEmail(req);
        const data = await callDbBridge<Record<string, unknown>>('decide_approval', {
          approvalId,
          decision,
          decidedBy,
          note: note || '',
        });
        res.json({ ok: true, ...data });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  apiRouter.post(
    '/autonomous/checkpoints/ack',
    blockInPublicMode,
    validateBody(schemas.autonomousCheckpointBody),
    async (req, res) => {
      try {
        const { checkpointId } = req.body as { checkpointId: string };
        const data = await callDbBridge<Record<string, unknown>>('ack_checkpoint', { checkpointId });
        res.json({ ok: true, ...data });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  apiRouter.post(
    '/ai/execute',
    enforceJsonSizeLimit(64 * 1024),
    aiRateLimiter,
    blockInPublicMode,
    validateBody(schemas.aiExecuteBody),
    async (req, res) => {
      try {
        const { prompt, accountEmail, accountName, directiveId, autonomousMode } = req.body as {
          prompt: string;
          accountEmail?: string;
          accountName?: string;
          directiveId?: string;
          autonomousMode?: 'auto' | 'assist';
        };
        const result = await runAiBrainCommand(
          prompt,
          accountEmail || 'admin@mcp-core.local',
          accountName,
          autonomousMode || 'auto',
        );
        if (directiveId) {
          await callDbBridge('mark_directive', { directiveId, status: 'ok' }).catch(() => undefined);
        }
        res.json({ ok: true, ...result });
      } catch (err) {
        if (err instanceof MissingApiKeyError) {
          res.status(503).json({
            ok: false,
            code: err.code,
            error: 'مفتاح GEMINI_API_KEY غير مهيّأ على الخادم حالياً (503 Service Unavailable).',
          });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ ok: false, error: message });
      }
    },
  );

  apiRouter.post(
    '/ai/speak',
    enforceJsonSizeLimit(32 * 1024),
    aiRateLimiter,
    blockInPublicMode,
    validateBody(schemas.aiSpeakBody),
    async (req, res) => {
      try {
        const { text } = req.body as { text: string };
        const audio = await speakJarvisReply(text);
        res.json({ ok: true, ...audio });
      } catch (err) {
        if (err instanceof MissingApiKeyError) {
          res.status(503).json({
            ok: false,
            code: err.code,
            error: 'مفتاح GEMINI_API_KEY غير مهيّأ على الخادم لتشغيل التوليد الصوتي (503 Service Unavailable).',
          });
          return;
        }
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // Cloud Daemon Status & Control + Authenticated Verification + Universal Installer
  apiRouter.get('/cloud/daemon', async (_req, res) => {
    const info = options.getDaemonInfo
      ? options.getDaemonInfo()
      : { running: false, pid: null, port: daemonPort, host: daemonHost, startedAt: null };
    let health: unknown = null;
    try {
      const r = await fetch(`http://127.0.0.1:${info.port}/health`);
      if (r.ok) health = await r.json();
    } catch {
      health = null;
    }
    res.json({
      ok: true,
      daemon: {
        running: info.running,
        pid: info.pid,
        port: info.port,
        startedAt: info.startedAt,
        authRequired: true,
        health,
      },
    });
  });

  apiRouter.post('/cloud/daemon', blockInPublicMode, validateBody(schemas.cloudDaemonBody), async (req, res) => {
    const { action } = req.body as { action: 'start' | 'stop' | 'test' };
    if (action === 'stop' || action === 'start') {
      const email = resolveRequestAccountEmail(req);
      const data = await callDbBridge<{ account: { capabilities?: CapabilityId[] } | null }>('get_account', { email });
      const caps = data.account?.capabilities ?? [...READ_ONLY_CAPABILITIES];
      if (!caps.includes('services_admin')) {
        res.status(403).json({
          ok: false,
          error: `التحكم بالخادم السحابي يتطلب اعتماد صلاحية (services_admin) للحساب (${email}).`,
        });
        return;
      }
      const status =
        action === 'stop'
          ? options.stopDaemon?.() ?? { running: false, pid: null, port: daemonPort, host: daemonHost, startedAt: null }
          : options.startDaemon?.() ?? { running: false, pid: null, port: daemonPort, host: daemonHost, startedAt: null };
      res.json({ ok: true, daemon: status });
      return;
    }

    const unauthProbe = await fetch(`http://127.0.0.1:${daemonPort}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'tools/list', params: {} }),
    });
    const authRes = await fetch(`http://127.0.0.1:${daemonPort}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${primaryToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/list',
        params: {},
      }),
    });
    const rpcRes = await authRes.json();
    res.json({
      ok: true,
      unauthenticatedStatus: unauthProbe.status,
      rpc: rpcRes,
    });
  });

  apiRouter.get('/cloud/install.sh', (req, res) => {
    const baseUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    const script = `#!/usr/bin/env bash
set -euo pipefail
INSTALL_DIR="\${MCP_INSTALL_DIR:-/opt/mcp-core-jarvis}"
export MCP_BUILD_MODE=cloud
export MCP_ENABLE_LOCAL_EXEC=false
echo "[JARVIS Cloud] Downloading standalone Python MCP bundle from ${baseUrl}..."
mkdir -p "$INSTALL_DIR"
curl -fsSL -H "Authorization: Bearer \${MCP_CLOUD_TOKEN:?Set MCP_CLOUD_TOKEN first}" "${baseUrl}/api/cloud/bundle.zip" -o /tmp/mcp-core-python-cloud.zip
python3 - <<'PY'
import zipfile, os
with zipfile.ZipFile("/tmp/mcp-core-python-cloud.zip") as zf:
    zf.extractall(os.environ.get("MCP_INSTALL_DIR", "/opt/mcp-core-jarvis"))
PY
cd "$INSTALL_DIR/mcp_server"
bash cloud-install.sh
`;
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.send(script);
  });

  apiRouter.get('/cloud/bundle.zip', async (_req, res) => {
    try {
      const zipBuffer = await buildCloudZipBuffer();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="mcp-core-python-cloud.zip"');
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.use('/api', apiBearerAuth, apiRateLimiter, apiRouter);

  return app;
}
