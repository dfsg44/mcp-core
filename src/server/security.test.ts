import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import {
  isLocalOnlyBuild,
  parseListenConfig,
  requireBearerAuthMiddleware,
  resolveAcceptedTokens,
  resolveBuildMode,
  sanitizeAuditMetadata,
  verifyBearerToken,
} from './security';

test('resolveBuildMode and isLocalOnlyBuild enforce strict public/cloud/local separation', () => {
  assert.equal(resolveBuildMode({}), 'cloud');
  assert.equal(resolveBuildMode({ MCP_BUILD_MODE: 'public' }), 'public');
  assert.equal(resolveBuildMode({ MCP_BUILD_MODE: 'public-readonly' }), 'public');
  assert.equal(resolveBuildMode({ MCP_BUILD_MODE: 'local' }), 'local');

  assert.equal(isLocalOnlyBuild({}), false);
  assert.equal(isLocalOnlyBuild({ MCP_BUILD_MODE: 'cloud', MCP_ENABLE_LOCAL_EXEC: 'true' }), false);
  assert.equal(isLocalOnlyBuild({ MCP_BUILD_MODE: 'public', MCP_ENABLE_LOCAL_EXEC: 'true' }), false);
  assert.equal(isLocalOnlyBuild({ MCP_BUILD_MODE: 'local', MCP_ENABLE_LOCAL_EXEC: 'false' }), false);
  assert.equal(isLocalOnlyBuild({ MCP_BUILD_MODE: 'local', MCP_ENABLE_LOCAL_EXEC: 'true' }), true);
});

test('parseListenConfig binds 127.0.0.1 by default and honors HOST, PORT, DAEMON_PORT, and CLI flags', () => {
  const defaults = parseListenConfig([], {});
  assert.deepEqual(defaults, {
    host: '127.0.0.1',
    port: 3000,
    daemonHost: '127.0.0.1',
    daemonPort: 8765,
  });

  const envConfigured = parseListenConfig([], {
    HOST: '0.0.0.0',
    PORT: '4100',
    DAEMON_HOST: '0.0.0.0',
    DAEMON_PORT: '9100',
  });
  assert.deepEqual(envConfigured, {
    host: '0.0.0.0',
    port: 4100,
    daemonHost: '0.0.0.0',
    daemonPort: 9100,
  });

  const cliOverride = parseListenConfig(['--port', '3000', '--host', '127.0.0.1'], {
    HOST: '0.0.0.0',
    PORT: '8080',
    DAEMON_PORT: '9200',
  });
  assert.deepEqual(cliOverride, {
    host: '127.0.0.1',
    port: 3000,
    daemonHost: '127.0.0.1',
    daemonPort: 9200,
  });
});

test('verifyBearerToken fails closed and supports constant-time token rotation', () => {
  const secret = 'super-secret-cloud-token-12345';
  const prevSecret = 'previous-rotated-cloud-token-67890';
  assert.equal(verifyBearerToken(undefined, secret).authorized, false);
  assert.equal(verifyBearerToken('', secret).authorized, false);
  assert.equal(verifyBearerToken('Basic abc123', secret).authorized, false);
  assert.equal(verifyBearerToken('Bearer wrong-token', secret).authorized, false);
  assert.equal(verifyBearerToken(`Bearer ${secret}`, '').authorized, false);
  assert.equal(verifyBearerToken(`Bearer ${secret}`, secret).authorized, true);

  const accepted = resolveAcceptedTokens(secret, { MCP_CLOUD_TOKEN_PREVIOUS: prevSecret });
  assert.equal(verifyBearerToken(`Bearer ${secret}`, accepted).authorized, true);
  assert.equal(verifyBearerToken(`Bearer ${prevSecret}`, accepted).authorized, true);
  assert.equal(verifyBearerToken('Bearer stale-other-token', accepted).authorized, false);
});

test('sanitizeAuditMetadata redacts tokens, secrets, and content fields', () => {
  const cleaned = sanitizeAuditMetadata({
    path: 'README.md',
    authorization: 'Bearer my-real-secret-token',
    content: 'private-file-contents',
    note: 'Bearer inline-token-1234',
  });
  assert.equal(cleaned.path, 'README.md');
  assert.equal(cleaned.authorization, '[REDACTED]');
  assert.equal(cleaned.content, '[REDACTED]');
  assert.equal(cleaned.note, 'Bearer [REDACTED]');
});

test('/mcp and /sse reject unauthenticated requests with 401 before executing any tool', async () => {
  const secret = 'test-bearer-secret-9876543210';
  let toolInvocations = 0;

  const app = express();
  app.use(express.json());
  const auth = requireBearerAuthMiddleware(() => secret);

  app.get('/sse', auth, (_req, res) => {
    toolInvocations += 1;
    res.status(200).send('ok');
  });

  app.post('/mcp', auth, (_req, res) => {
    toolInvocations += 1;
    res.status(200).json({ jsonrpc: '2.0', id: 1, result: { ok: true } });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Missing token -> 401, zero tool invocations
    const noAuthMcp = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(noAuthMcp.status, 401);
    assert.equal(toolInvocations, 0);

    // 2. Wrong token on /sse -> 401, zero tool invocations
    const badAuthSse = await fetch(`${baseUrl}/sse`, {
      headers: { Authorization: 'Bearer wrong-secret' },
    });
    assert.equal(badAuthSse.status, 401);
    assert.equal(toolInvocations, 0);

    // 3. Valid bearer token -> 200
    const validMcp = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(validMcp.status, 200);
    assert.equal(toolInvocations, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
