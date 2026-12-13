import { spawn } from 'node:child_process';
import path from 'node:path';
import { isLocalOnlyBuild, resolveBuildMode } from './security';

const WORKSPACE_ROOT = process.cwd();
const MCP_SERVER_PATH = path.join(WORKSPACE_ROOT, 'mcp_server', 'server.py');
const DB_MANAGER_PATH = path.join(WORKSPACE_ROOT, 'mcp_server', 'db_manager.py');

function pythonSecurityEnv(): NodeJS.ProcessEnv {
  const mode = resolveBuildMode(process.env);
  const localEnabled = isLocalOnlyBuild(process.env);
  return {
    ...process.env,
    MCP_WORKSPACE_ROOT: WORKSPACE_ROOT,
    MCP_BUILD_MODE: mode,
    MCP_ENABLE_LOCAL_EXEC: localEnabled ? 'true' : 'false',
    PYTHONIOENCODING: 'utf-8',
  };
}

function execPythonStdin(scriptPath: string, args: string[], stdinText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [scriptPath, ...args], {
      cwd: WORKSPACE_ROOT,
      env: pythonSecurityEnv(),
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf-8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf-8');
    });
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code !== 0 && !stdout.trim()) {
        reject(new Error(stderr.trim() || `Python exited with code ${code}`));
        return;
      }
      resolve(stdout.trim());
    });

    child.stdin.write(stdinText);
    child.stdin.end();
  });
}

export async function callPythonJsonRpc(rpcPayload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const rawOut = await execPythonStdin(
    MCP_SERVER_PATH,
    ['--transport', 'stdio'],
    `${JSON.stringify(rpcPayload)}\n`,
  );
  const lines = rawOut.split('\n').filter((l) => l.trim().length > 0);
  const lastLine = lines[lines.length - 1];
  if (!lastLine) {
    return {
      jsonrpc: '2.0',
      id: rpcPayload.id ?? null,
      error: { code: -32000, message: 'Empty response from Python MCP server' },
    };
  }
  return JSON.parse(lastLine) as Record<string, unknown>;
}

export async function callPythonMcpTool<T = unknown>(
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const parsed = (await callPythonJsonRpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: toolName,
      arguments: args,
    },
  })) as {
    result?: { content?: Array<{ text?: string }> };
    error?: { message?: string };
  };

  if (parsed.error) {
    throw new Error(parsed.error.message || `MCP tool ${toolName} failed`);
  }

  const textPayload = parsed.result?.content?.[0]?.text;
  if (typeof textPayload !== 'string') {
    throw new Error(`Invalid MCP response payload for ${toolName}`);
  }

  return JSON.parse(textPayload) as T;
}

export async function callDbBridge<T = unknown>(
  command:
    | 'init'
    | 'tables'
    | 'preview_table'
    | 'sql'
    | 'open_account'
    | 'get_account'
    | 'approve_account'
    | 'revoke_account'
    | 'list_accounts'
    | 'save_memory'
    | 'get_memories'
    | 'delete_memory'
    | 'list_tasks'
    | 'add_task'
    | 'complete_task'
    | 'list_approvals'
    | 'decide_approval'
    | 'list_checkpoints'
    | 'ack_checkpoint'
    | 'list_lessons'
    | 'radar'
    | 'list_directives'
    | 'mark_directive'
    | 'audit_log',
  payload: Record<string, unknown> = {},
): Promise<T> {
  const rawOut = await execPythonStdin(DB_MANAGER_PATH, [command], JSON.stringify(payload));
  const parsed = JSON.parse(rawOut) as { ok: boolean; error?: string } & T;
  if (!parsed.ok) {
    throw new Error(parsed.error || `DB bridge command ${command} failed`);
  }
  return parsed;
}

export async function buildCloudZipBuffer(): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pyScript = `
import io, os, sys, zipfile
from pathlib import Path

root = Path(os.environ["MCP_WORKSPACE_ROOT"]) / "mcp_server"
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
    for p in sorted(root.rglob("*")):
        if p.is_file() and "__pycache__" not in p.parts and not p.name.startswith("test_"):
            zf.write(p, arcname=str(Path("mcp_server") / p.relative_to(root)))
sys.stdout.buffer.write(buf.getvalue())
`;
    const child = spawn('python3', ['-c', pyScript], {
      cwd: WORKSPACE_ROOT,
      env: { ...process.env, MCP_WORKSPACE_ROOT: WORKSPACE_ROOT },
    });
    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr || `Zip builder failed (${code})`));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
  });
}
