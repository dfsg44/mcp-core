export type BuildMode = 'public' | 'cloud' | 'local';

export const READ_ONLY_CAPABILITIES = [
  'files_read',
  'db_read',
  'logs_audit',
  'computer_telemetry',
] as const;

export const PRIVILEGED_CAPABILITIES = [
  'files_write',
  'terminal_exec',
  'db_write',
  'services_admin',
] as const;

export const COMPREHENSIVE_CAPABILITIES = [
  ...READ_ONLY_CAPABILITIES,
  ...PRIVILEGED_CAPABILITIES,
] as const;

export const PUBLIC_READ_ONLY_TOOLS = [
  'fs_list_dir',
  'fs_read_file',
  'db_list_tables',
  'db_preview_table',
  'service_list',
  'logs_tail',
  'system_metrics',
  'system_processes',
  'jarvis_diagnostic',
] as const;

export type CapabilityId = (typeof COMPREHENSIVE_CAPABILITIES)[number];

export interface CapabilityMeta {
  id: CapabilityId;
  tier: 'read_only' | 'privileged';
  labelAr: string;
  descriptionAr: string;
}

export const CAPABILITY_CATALOG: CapabilityMeta[] = [
  { id: 'files_read', tier: 'read_only', labelAr: 'قراءة ملفات المشروع', descriptionAr: 'استعراض وقراءة الملفات فقط' },
  { id: 'db_read', tier: 'read_only', labelAr: 'قراءة جداول البيانات', descriptionAr: 'معاينة الجداول والبيانات للقراءة فقط' },
  { id: 'logs_audit', tier: 'read_only', labelAr: 'السجلات والتدقيق', descriptionAr: 'مراقبة وتصفية سجلات النظام' },
  { id: 'computer_telemetry', tier: 'read_only', labelAr: 'مؤشرات الحاسوب', descriptionAr: 'قراءة موارد المعالج والذاكرة والقرص' },
  { id: 'files_write', tier: 'privileged', labelAr: 'تعديل وحذف الملفات', descriptionAr: 'إنشاء وتعديل وحذف ملفات المشروع (يتطلب اعتماداً)' },
  { id: 'terminal_exec', tier: 'privileged', labelAr: 'تنفيذ الأوامر الطرفية', descriptionAr: 'متاح في الوضع المحلي فقط عند تفعيل علم التشغيل المحلي' },
  { id: 'db_write', tier: 'privileged', labelAr: 'استعلامات SQL وتعديلها', descriptionAr: 'متاح في الوضع المحلي فقط عند تفعيل علم التشغيل المحلي' },
  { id: 'services_admin', tier: 'privileged', labelAr: 'سجل الخدمات في SQLite (Registry)', descriptionAr: 'تحديث صفوف سجل الخدمات في قاعدة البيانات فقط، مع إدارة الخادم المحلي' },
];

export interface OperatorAccount {
  id: string;
  name: string;
  email: string;
  role: string;
  status: 'active';
  approvalStatus: 'read_only' | 'approved';
  capabilities: CapabilityId[];
  rememberSession: true;
  createdAt: string;
  lastActiveAt: string;
}

/**
 * Normalizes and validates a new operator account.
 * Defaults strictly to read-only capabilities; write and exec capabilities
 * require explicit server-side approval.
 */
export function buildActiveAccountRecord(input: {
  id?: string;
  name?: string;
  email: string;
  role?: string;
  now?: string;
}): OperatorAccount {
  const email = input.email.trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new Error('البريد الإلكتروني أو المعرّف غير صالح');
  }
  const fallbackName = email.split('@')[0] || 'مشغّل';
  const name = (input.name ?? '').trim() || fallbackName;
  const timestamp = input.now || new Date().toISOString();
  const id = input.id || `acc_${email.replace(/[^a-z0-9]/g, '_')}`;

  return {
    id,
    name,
    email,
    role: input.role || 'read_only_operator',
    status: 'active',
    approvalStatus: 'read_only',
    capabilities: [...READ_ONLY_CAPABILITIES],
    rememberSession: true,
    createdAt: timestamp,
    lastActiveAt: timestamp,
  };
}

export function hasAccountCapability(
  account: Pick<OperatorAccount, 'capabilities'> | null | undefined,
  cap: CapabilityId,
): boolean {
  return Boolean(account && account.capabilities.includes(cap));
}

export function normalizeWorkspacePath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').trim().replace(/^\/+/, '');
  const segments = normalized.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '..' || seg === '.') {
      throw new Error(`مسار غير مسموح خارج نطاق المشروع: ${rawPath}`);
    }
  }
  return segments.join('/');
}

export type CommandRisk = 'safe' | 'elevated' | 'blocked';

const BLOCKED_PATTERNS = [
  /\brm\s+-[a-z]*r[a-z]*f[a-z]*\b/i,
  /\brm\s+-[a-z]*f[a-z]*r[a-z]*\b/i,
  /\brm\s+.*--recursive\b/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /:\(\)\{\s*:\|\:&\s*\};:/,
  /\bshutdown\b/i,
  /\breboot\b/i,
  /\bhalt\b/i,
  /\bpoweroff\b/i,
];

const ELEVATED_PATTERNS = [
  /\brm\s+/i,
  /\bmv\s+/i,
  /\bchmod\b/i,
  /\bchown\b/i,
  /\bkill\b/i,
  /\bsystemctl\b/i,
  /\bpip\s+install\b/i,
  /\bnpm\s+install\b/i,
];

export function classifyTerminalCommand(command: string): CommandRisk {
  const trimmed = command.trim();
  if (!trimmed) return 'blocked';
  if (BLOCKED_PATTERNS.some((re) => re.test(trimmed))) return 'blocked';
  if (ELEVATED_PATTERNS.some((re) => re.test(trimmed))) return 'elevated';
  return 'safe';
}

export function classifySqlOperation(sql: string): 'read' | 'write' | 'ddl' {
  const head = sql.trim().split(/\s+/)[0]?.toUpperCase() || '';
  if (head === 'SELECT' || head === 'PRAGMA' || head === 'EXPLAIN' || head === 'WITH') {
    return 'read';
  }
  if (head === 'CREATE' || head === 'ALTER' || head === 'DROP') {
    return 'ddl';
  }
  return 'write';
}
