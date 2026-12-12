import type { CapabilityId } from '../lib/mcp-policy';

export type WorkspaceTab =
  | 'ai-brain'
  | 'files-terminal'
  | 'database'
  | 'services-logs'
  | 'cloud-install';

export interface SystemMetrics {
  hostname: string;
  os: string;
  release: string;
  arch: string;
  pythonVersion: string;
  cpuCores: number;
  loadAvg: number[];
  memory: {
    totalMb: number;
    usedMb: number;
    percent: number;
  };
  disk: {
    totalGb: number;
    usedGb: number;
    freeGb: number;
    percent: number;
  };
  uptimeSeconds: number;
  workspaceRoot: string;
}

export interface SecurityPosture {
  buildMode: 'public' | 'cloud' | 'local';
  localExecEnabled: boolean;
  authRequiredForMcp: boolean;
  authRequiredForApi?: boolean;
  defaultAccountMode: 'read_only';
  serviceControlMode: 'registry_record_only';
  geminiModels: {
    primary: string;
    fallback: string;
    tts: string;
    docsUrl: string;
  };
}

export interface AccountRecord {
  id: string;
  name: string;
  email: string;
  role: string;
  status: 'active';
  approvalStatus: 'read_only' | 'approved';
  capabilities: CapabilityId[];
  rememberSession: boolean;
  createdAt: string;
  lastActiveAt: string;
}

export interface FileEntry {
  name: string;
  path: string;
  type: 'directory' | 'file';
  size: number;
  modifiedAt: number;
}

export interface DbColumn {
  name: string;
  type: string;
  notnull: boolean;
  pk: boolean;
}

export interface DbTableInfo {
  name: string;
  type: string;
  rowCount: number;
  columns: DbColumn[];
}

export interface DbQueryResult {
  kind: 'query' | 'execute';
  table?: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount?: number;
  changes?: number;
  lastRowId?: number;
}

export interface ServiceRecord {
  id: string;
  name: string;
  display_name: string;
  command: string;
  status: 'running' | 'stopped';
  port: number | null;
  pid: number | null;
  auto_restart: number;
  updated_at: string;
}

export interface AuditLogRecord {
  id: number;
  timestamp: string;
  level: string;
  source: string;
  account_email: string;
  action: string;
  detail: string;
}

export interface AiToolStep {
  tool: string;
  args: Record<string, unknown>;
  status: 'ok' | 'error';
  resultPreview: string;
  durationMs: number;
}

export interface AiExecutionHistoryItem {
  id: string;
  prompt: string;
  reply: string;
  model: string;
  steps: AiToolStep[];
  createdAt: string;
  error?: string;
}

export interface JarvisDirective {
  id: string;
  title: string;
  prompt: string;
  schedule_label: string;
  last_run_at: string | null;
  last_status: string | null;
}

export interface JarvisMemoryItem {
  id: number;
  account_email: string;
  kind: string;
  memory_key: string;
  memory_value: string;
  created_at: string;
}

export interface CloudDaemonStatus {
  running: boolean;
  pid: number | null;
  port: number;
  startedAt: string | null;
  authRequired?: boolean;
  health?: {
    status: string;
    buildMode?: string;
    authRequired?: boolean;
    toolsCount: number;
    server?: { name: string; version: string; protocolVersion: string };
  } | null;
}
