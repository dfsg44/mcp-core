export type CloudProviderTarget = 'docker' | 'linux-systemd' | 'cloud-run' | 'stdio-local';

export interface CloudDeployConfig {
  provider: CloudProviderTarget;
  port: number;
  workspacePath: string;
  serverName: string;
  publicHost: string;
  enableAuthToken: boolean;
}

export function generateMcpClientConfig(config: CloudDeployConfig): string {
  const cleanName = config.serverName.trim() || 'mcp-core-python';
  if (config.provider === 'stdio-local') {
    return JSON.stringify(
      {
        mcpServers: {
          [cleanName]: {
            command: 'python3',
            args: [`${config.workspacePath.replace(/\/$/, '')}/mcp_server/server.py`],
            env: {
              MCP_WORKSPACE_ROOT: config.workspacePath,
              MCP_BUILD_MODE: 'local',
              MCP_ENABLE_LOCAL_EXEC: 'false',
            },
          },
        },
      },
      null,
      2,
    );
  }

  const cleanHost = config.publicHost.replace(/\/$/, '') || `http://127.0.0.1:${config.port}`;
  return JSON.stringify(
    {
      mcpServers: {
        [cleanName]: {
          transport: 'sse',
          url: `${cleanHost}/sse`,
          endpoint: `${cleanHost}/mcp`,
          headers: {
            Authorization: 'Bearer ${MCP_CLOUD_TOKEN}',
          },
        },
      },
    },
    null,
    2,
  );
}

export function generateCloudInstallScript(config: CloudDeployConfig): string {
  const port = Number.isFinite(config.port) ? config.port : 8765;
  const workspace = config.workspacePath.trim() || '/srv/workspace';

  if (config.provider === 'docker') {
    return [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      '# Provide MCP_CLOUD_TOKEN from your secret manager; generates a local random token only if unset.',
      'export MCP_CLOUD_TOKEN="${MCP_CLOUD_TOKEN:-$(python3 -c \'import secrets; print(secrets.token_hex(24))\')}"',
      `docker build -t ${config.serverName || 'mcp-core-python'} ./mcp_server`,
      `docker run -d --name ${config.serverName || 'mcp-core-python'} \\`,
      `  -p 127.0.0.1:${port}:${port} \\`,
      `  -v "${workspace}:/workspace" \\`,
      `  -e MCP_WORKSPACE_ROOT=/workspace \\`,
      `  -e MCP_BUILD_MODE=cloud \\`,
      `  -e MCP_ENABLE_LOCAL_EXEC=false \\`,
      `  -e DAEMON_HOST=0.0.0.0 \\`,
      `  -e DAEMON_PORT=${port} \\`,
      `  -e MCP_CLOUD_TOKEN="$MCP_CLOUD_TOKEN" \\`,
      `  --restart unless-stopped \\`,
      `  ${config.serverName || 'mcp-core-python'}`,
    ].join('\n');
  }

  if (config.provider === 'cloud-run') {
    const svc = (config.serverName || 'mcp-core-python').toLowerCase().replace(/[^a-z0-9-]/g, '-');
    return [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      '# Store MCP_CLOUD_TOKEN in Google Secret Manager; never commit or print tokens.',
      `gcloud run deploy ${svc} \\`,
      '  --source ./mcp_server \\',
      '  --region europe-west1 \\',
      `  --port ${port} \\`,
      '  --no-allow-unauthenticated \\',
      `  --set-env-vars "MCP_WORKSPACE_ROOT=/workspace,MCP_BUILD_MODE=cloud,MCP_ENABLE_LOCAL_EXEC=false,DAEMON_HOST=0.0.0.0,DAEMON_PORT=${port}" \\`,
      '  --set-secrets "MCP_CLOUD_TOKEN=mcp-cloud-token:latest"',
    ].join('\n');
  }

  if (config.provider === 'stdio-local') {
    return [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'export HOST=127.0.0.1',
      'export MCP_BUILD_MODE=local',
      'export MCP_ENABLE_LOCAL_EXEC=false # Set true only for explicit personal local-only JARVIS use',
      'python3 mcp_server/server.py --check',
      'python3 mcp_server/server.py',
    ].join('\n');
  }

  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `export DAEMON_PORT=${port}`,
    'export DAEMON_HOST=127.0.0.1',
    `export MCP_WORKSPACE_ROOT="${workspace}"`,
    'export MCP_BUILD_MODE=cloud',
    'export MCP_ENABLE_LOCAL_EXEC=false',
    'bash mcp_server/cloud-install.sh',
  ].join('\n');
}
