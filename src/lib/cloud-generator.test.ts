import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCloudInstallScript, generateMcpClientConfig } from './cloud-generator';

test('generateMcpClientConfig produces valid SSE cloud config', () => {
  const jsonText = generateMcpClientConfig({
    provider: 'docker',
    port: 8765,
    workspacePath: '/srv/project',
    serverName: 'mcp-core-cloud',
    publicHost: 'https://mcp.example.com',
    enableAuthToken: true,
  });

  const parsed = JSON.parse(jsonText);
  assert.equal(parsed.mcpServers['mcp-core-cloud'].transport, 'sse');
  assert.equal(parsed.mcpServers['mcp-core-cloud'].url, 'https://mcp.example.com/sse');
  assert.equal(parsed.mcpServers['mcp-core-cloud'].headers.Authorization, 'Bearer ${MCP_CLOUD_TOKEN}');
});

test('generateMcpClientConfig produces valid stdio config for local clients', () => {
  const jsonText = generateMcpClientConfig({
    provider: 'stdio-local',
    port: 8765,
    workspacePath: '/home/dev/app',
    serverName: 'local-mcp',
    publicHost: '',
    enableAuthToken: false,
  });

  const parsed = JSON.parse(jsonText);
  assert.equal(parsed.mcpServers['local-mcp'].command, 'python3');
  assert.deepEqual(parsed.mcpServers['local-mcp'].args, ['/home/dev/app/mcp_server/server.py']);
});

test('generateCloudInstallScript formats docker and linux systemd installers', () => {
  const dockerScript = generateCloudInstallScript({
    provider: 'docker',
    port: 9000,
    workspacePath: '/data/proj',
    serverName: 'mcp-prod',
    publicHost: 'https://mcp.prod',
    enableAuthToken: false,
  });
  assert.match(dockerScript, /docker build -t mcp-prod/);
  assert.match(dockerScript, /-p 127\.0\.0\.1:9000:9000/);
  assert.match(dockerScript, /-e DAEMON_PORT=9000/);

  const systemdScript = generateCloudInstallScript({
    provider: 'linux-systemd',
    port: 8765,
    workspacePath: '/opt/app',
    serverName: 'mcp-prod',
    publicHost: '',
    enableAuthToken: false,
  });
  assert.match(systemdScript, /export DAEMON_HOST=127\.0\.0\.1/);
  assert.match(systemdScript, /export DAEMON_PORT=8765/);
  assert.match(systemdScript, /bash mcp_server\/cloud-install\.sh/);
});
