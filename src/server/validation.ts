import type { NextFunction, Request, Response } from 'express';
import { z, type ZodType } from 'zod';
import { COMPREHENSIVE_CAPABILITIES } from '../lib/mcp-policy';

export const schemas = {
  mcpRpcBody: z.object({
    jsonrpc: z.literal('2.0').default('2.0'),
    id: z.union([z.string(), z.number(), z.null()]).optional(),
    method: z.string().trim().min(1).max(120),
    params: z.record(z.string(), z.unknown()).optional(),
  }),

  openAccountBody: z.object({
    name: z.string().trim().max(80).optional().default(''),
    email: z.string().trim().email('البريد الإلكتروني غير صالح').max(120),
  }),

  approveAccountBody: z.object({
    email: z.string().trim().email('البريد الإلكتروني غير صالح').max(120),
    capabilities: z.array(z.enum(COMPREHENSIVE_CAPABILITIES)).max(8),
    confirmApproval: z.literal(true, {
      error: 'يتطلب الأمر تأكيداً صريحاً لمنح صلاحيات الكتابة أو التنفيذ.',
    }),
  }),

  revokeAccountBody: z.object({
    email: z.string().trim().email('البريد الإلكتروني غير صالح').max(120),
  }),

  filesListQuery: z.object({
    path: z.string().max(300).optional().default(''),
  }),

  filesReadQuery: z.object({
    path: z.string().trim().min(1, 'File path is required').max(300),
  }),

  filesWriteBody: z.object({
    path: z.string().trim().min(1, 'File path is required').max(300),
    content: z.string().max(400_000, 'File content exceeds size limit'),
    accountEmail: z.string().trim().email().max(120).optional(),
  }),

  filesDeleteQuery: z.object({
    path: z.string().trim().min(1, 'File path is required').max(300),
  }),

  terminalExecBody: z.object({
    command: z.string().trim().min(1, 'Command is required').max(500),
    accountEmail: z.string().trim().email().max(120).optional(),
  }),

  dbPreviewQuery: z.object({
    table: z
      .string()
      .trim()
      .min(1, 'Table name is required')
      .max(64)
      .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'Invalid SQLite table identifier'),
    limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  }),

  dbQueryBody: z.object({
    sql: z.string().trim().min(1, 'SQL statement is required').max(4000),
    accountEmail: z.string().trim().email().max(120).optional(),
  }),

  serviceRegistryBody: z.object({
    serviceId: z
      .string()
      .trim()
      .min(1, 'serviceId is required')
      .max(80)
      .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid service identifier'),
    action: z.enum(['start', 'stop', 'restart']),
    accountEmail: z.string().trim().email().max(120).optional(),
  }),

  logsQuery: z.object({
    limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  }),

  aiMemoryQuery: z.object({
    accountEmail: z.string().trim().email().max(120).optional().default('admin@mcp-core.local'),
  }),

  aiMemoryBody: z.object({
    accountEmail: z.string().trim().email().max(120).optional(),
    key: z.string().trim().min(1, 'Key is required').max(100),
    value: z.string().trim().min(1, 'Value is required').max(2000),
  }),

  aiMemoryDeleteQuery: z.object({
    accountEmail: z.string().trim().email().max(120).optional().default('admin@mcp-core.local'),
    key: z.string().trim().min(1, 'Key is required').max(100),
  }),

  aiExecuteBody: z.object({
    prompt: z.string().trim().min(1, 'يرجى إدخال أمر أو سؤال لجارفِس').max(4000),
    accountEmail: z.string().trim().email().max(120).optional(),
    accountName: z.string().trim().max(80).optional(),
    directiveId: z.string().trim().max(80).optional(),
    autonomousMode: z.enum(['auto', 'assist']).optional().default('auto'),
  }),

  aiSpeakBody: z.object({
    text: z.string().trim().min(1, 'No speakable text provided').max(1000),
  }),

  autonomousTaskBody: z.object({
    action: z.enum(['add', 'complete']),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).optional().default(''),
    priority: z.enum(['low', 'normal', 'high', 'urgent']).optional().default('normal'),
    taskId: z.coerce.number().int().positive().optional(),
    outcomeNote: z.string().trim().max(1000).optional().default(''),
  }),

  autonomousApprovalBody: z.object({
    approvalId: z.string().trim().min(4).max(40),
    decision: z.enum(['approved', 'rejected']),
    note: z.string().trim().max(400).optional().default(''),
  }),

  autonomousCheckpointBody: z.object({
    checkpointId: z.string().trim().min(4).max(40),
  }),

  cloudDaemonBody: z.object({
    action: z.enum(['start', 'stop', 'test']),
    accountEmail: z.string().trim().email().max(120).optional(),
  }),
};

export function validateBody<T>(schema: ZodType<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      res.status(400).json({
        ok: false,
        error: issue?.message || 'بيانات الطلب غير صالحة',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }
    req.body = parsed.data;
    next();
  };
}

export function validateQuery<T extends Record<string, unknown>>(schema: ZodType<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.query ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      res.status(400).json({
        ok: false,
        error: issue?.message || 'معاملات الاستعلام غير صالحة',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }
    res.locals.validatedQuery = parsed.data;
    next();
  };
}
