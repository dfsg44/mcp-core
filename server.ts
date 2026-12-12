import 'dotenv/config';
import express from 'express';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createMcpApp, type DaemonInfo } from './src/server/app';
import { callDbBridge } from './src/server/pythonBridge';
import {
  isLocalOnlyBuild,
  parseListenConfig,
  resolveBuildMode,
  resolveCloudToken,
} from './src/server/security';

const LISTEN = parseListenConfig(process.argv.slice(2), process.env);
const BUILD_MODE = resolveBuildMode(process.env);
const LOCAL_EXEC_ENABLED = isLocalOnlyBuild(process.env);
const CLOUD_TOKEN = resolveCloudToken(process.env);

let cloudDaemonProc: ChildProcess | null = null;
let cloudDaemonStartedAt: string | null = null;

function getDaemonInfo(): DaemonInfo {
  return {
    running: Boolean(cloudDaemonProc && !cloudDaemonProc.killed && cloudDaemonProc.exitCode === null),
    pid: cloudDaemonProc?.pid ?? null,
    port: LISTEN.daemonPort,
    host: LISTEN.daemonHost,
    startedAt: cloudDaemonStartedAt,
  };
}

function startPythonCloudDaemon(): DaemonInfo {
  if (cloudDaemonProc && !cloudDaemonProc.killed && cloudDaemonProc.exitCode === null) {
    return getDaemonInfo();
  }

  const proc = spawn(
    'python3',
    [
      path.join(process.cwd(), 'mcp_server', 'server.py'),
      '--transport',
      'http',
      '--host',
      LISTEN.daemonHost,
      '--port',
      String(LISTEN.daemonPort),
    ],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        MCP_WORKSPACE_ROOT: process.cwd(),
        MCP_CLOUD_TOKEN: CLOUD_TOKEN,
        MCP_BUILD_MODE: BUILD_MODE,
        MCP_ENABLE_LOCAL_EXEC: LOCAL_EXEC_ENABLED ? 'true' : 'false',
        DAEMON_HOST: LISTEN.daemonHost,
        DAEMON_PORT: String(LISTEN.daemonPort),
        PYTHONIOENCODING: 'utf-8',
      },
      stdio: 'ignore',
    },
  );
  cloudDaemonProc = proc;
  cloudDaemonStartedAt = new Date().toISOString();
  proc.on('exit', () => {
    cloudDaemonProc = null;
    cloudDaemonStartedAt = null;
  });

  return getDaemonInfo();
}

function stopPythonCloudDaemon(): DaemonInfo {
  if (cloudDaemonProc && !cloudDaemonProc.killed) {
    cloudDaemonProc.kill('SIGTERM');
  }
  cloudDaemonProc = null;
  cloudDaemonStartedAt = null;
  return getDaemonInfo();
}

async function startServer() {
  await callDbBridge('init');
  startPythonCloudDaemon();

  const app = createMcpApp({
    buildMode: BUILD_MODE,
    localExecEnabled: LOCAL_EXEC_ENABLED,
    host: LISTEN.host,
    cloudToken: CLOUD_TOKEN,
    daemonHost: LISTEN.daemonHost,
    daemonPort: LISTEN.daemonPort,
    getDaemonInfo,
    startDaemon: startPythonCloudDaemon,
    stopDaemon: stopPythonCloudDaemon,
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(LISTEN.port, LISTEN.host, () => {
    // Never log secrets or real tokens.
    console.log(
      `MCP Core JARVIS Control Center running on http://${LISTEN.host}:${LISTEN.port} (mode=${BUILD_MODE}, daemon=${LISTEN.daemonHost}:${LISTEN.daemonPort})`,
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
