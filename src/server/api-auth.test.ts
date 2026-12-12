import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createMcpApp, extractExpressRoutes } from './app';

async function startTestServer(app: ReturnType<typeof createMcpApp>) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('extractExpressRoutes enumerates all /api/* routes and proves 401 (no token & wrong token) for EVERY route', async () => {
  const secret = 'cloud-route-enum-token-0123456789';
  const app = createMcpApp({
    buildMode: 'cloud',
    host: '127.0.0.1',
    cloudToken: secret,
    apiRateLimitMax: 500,
    mcpRateLimitMax: 500,
    aiRateLimitMax: 500,
  });

  const routes = extractExpressRoutes(app);
  const apiRoutes = routes.filter((r) => r.path.startsWith('/api/'));
  assert.ok(apiRoutes.length >= 20, `Expected >=20 /api/* routes, got ${apiRoutes.length}`);
  assert.ok(routes.some((r) => r.method === 'GET' && r.path === '/health'));
  assert.ok(routes.some((r) => r.method === 'POST' && r.path === '/mcp'));
  assert.ok(routes.some((r) => r.method === 'GET' && r.path === '/sse'));

  const { baseUrl, close } = await startTestServer(app);
  try {
    // 1. Minimal /health returns 200 without auth
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.mode, 'cloud');
    assert.equal(healthJson.authRequired, true);
    assert.equal('metrics' in healthJson, false);

    // 2. Every enumerated /api/* route + /mcp + /sse rejects missing AND wrong bearer tokens with 401
    const protectedRoutes = routes.filter((r) => r.path !== '/health');
    const results: Array<{ method: string; path: string; noAuth: number; wrongAuth: number }> = [];

    for (const route of protectedRoutes) {
      const headersNoAuth: Record<string, string> = {};
      const headersWrongAuth: Record<string, string> = { Authorization: 'Bearer wrong-invalid-token-999' };
      const initBase: RequestInit = { method: route.method };
      if (route.method !== 'GET' && route.method !== 'HEAD') {
        headersNoAuth['Content-Type'] = 'application/json';
        headersWrongAuth['Content-Type'] = 'application/json';
        initBase.body = JSON.stringify({});
      }

      const noAuthRes = await fetch(`${baseUrl}${route.path}`, { ...initBase, headers: headersNoAuth });
      const wrongAuthRes = await fetch(`${baseUrl}${route.path}`, { ...initBase, headers: headersWrongAuth });
      await noAuthRes.arrayBuffer();
      await wrongAuthRes.arrayBuffer();

      results.push({
        method: route.method,
        path: route.path,
        noAuth: noAuthRes.status,
        wrongAuth: wrongAuthRes.status,
      });

      assert.equal(noAuthRes.status, 401, `${route.method} ${route.path} without auth returned ${noAuthRes.status}`);
      assert.equal(wrongAuthRes.status, 401, `${route.method} ${route.path} with wrong auth returned ${wrongAuthRes.status}`);
    }

    console.log(
      `[ROUTE_401_ENUM] Verified ${results.length} protected routes (${apiRoutes.length} /api routes + /mcp + /sse):\n` +
        results.map((r) => `  ${r.method.padEnd(6)} ${r.path.padEnd(26)} noAuth=${r.noAuth} wrongAuth=${r.wrongAuth}`).join('\n'),
    );
  } finally {
    await close();
  }
});

test('enforces rate limiting (429), body size limits (413), zod validation (400), and 503 on missing GEMINI_API_KEY', async () => {
  const secret = 'cloud-validation-token-9876543210';
  const origKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const app = createMcpApp({
    buildMode: 'cloud',
    cloudToken: secret,
    aiRateLimitMax: 2,
    mcpRateLimitMax: 2,
  });
  const { baseUrl, close } = await startTestServer(app);

  try {
    // 1. Zod validation (400)
    const badAccount = await fetch(`${baseUrl}/api/accounts/open`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ name: 'Bad', email: 'not-an-email' }),
    });
    assert.equal(badAccount.status, 400);

    const badApprove = await fetch(`${baseUrl}/api/accounts/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ email: 'ops@example.com', capabilities: ['files_write'] }),
    });
    assert.equal(badApprove.status, 400);

    const badTable = await fetch(`${baseUrl}/api/db/preview?table=accounts;DROP%20TABLE`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
    assert.equal(badTable.status, 400);

    // 2. Oversized body (>64KB on /api/ai/execute and /mcp) -> 413
    const oversizedPayload = JSON.stringify({ prompt: 'A'.repeat(70 * 1024) });
    const tooLargeAi = await fetch(`${baseUrl}/api/ai/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: oversizedPayload,
    });
    assert.equal(tooLargeAi.status, 413);

    const tooLargeMcp = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'B'.repeat(70 * 1024) } }),
    });
    assert.equal(tooLargeMcp.status, 413);

    // 3. Missing GEMINI_API_KEY returns 503 (never 500), and 3rd request hits 429 rate limiter
    const ai1 = await fetch(`${baseUrl}/api/ai/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ prompt: 'فحص سريع للنظام' }),
    });
    assert.equal(ai1.status, 503);
    const ai1Body = (await ai1.json()) as { code?: string };
    assert.equal(ai1Body.code, 'GEMINI_API_KEY_MISSING');

    const speak2 = await fetch(`${baseUrl}/api/ai/speak`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ text: 'مرحباً' }),
    });
    assert.equal(speak2.status, 503);

    const ai3RateLimited = await fetch(`${baseUrl}/api/ai/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ prompt: 'الطلب الثالث' }),
    });
    assert.equal(ai3RateLimited.status, 429);
    assert.ok(ai3RateLimited.headers.get('retry-after'));
  } finally {
    if (origKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = origKey;
    }
    await close();
  }
});

test('public read-only build enforces 403 on write/AI endpoints and supports token rotation', async () => {
  const primary = 'primary-rotation-token-123456';
  const previous = 'previous-rotation-token-abcdef';
  const origPrev = process.env.MCP_CLOUD_TOKEN_PREVIOUS;
  process.env.MCP_CLOUD_TOKEN_PREVIOUS = previous;

  const app = createMcpApp({
    buildMode: 'public',
    cloudToken: primary,
  });
  const { baseUrl, close } = await startTestServer(app);

  try {
    // Token rotation works for GET /api/system/security
    const secPrev = await fetch(`${baseUrl}/api/system/security`, {
      headers: { Authorization: `Bearer ${previous}` },
    });
    assert.equal(secPrev.status, 200);
    const secJson = (await secPrev.json()) as { security: { buildMode: string } };
    assert.equal(secJson.security.buildMode, 'public');

    // Clear previous token -> immediately rejected with 401
    delete process.env.MCP_CLOUD_TOKEN_PREVIOUS;
    const secExpired = await fetch(`${baseUrl}/api/system/security`, {
      headers: { Authorization: `Bearer ${previous}` },
    });
    assert.equal(secExpired.status, 401);

    // Mutating and AI endpoints return 403 in public build mode even with valid primary token
    for (const [path, body] of [
      ['/api/accounts/open', { name: 'Public', email: 'pub@example.com' }],
      ['/api/files/write', { path: 'x.txt', content: 'abc' }],
      ['/api/services/registry', { serviceId: 'cloud-sync-daemon', action: 'start' }],
      ['/api/ai/memory', { key: 'k', value: 'v' }],
      ['/api/ai/execute', { prompt: 'hello' }],
      ['/api/ai/speak', { text: 'hello' }],
    ] as const) {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${primary}`,
        },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 403, `Expected 403 in public mode for ${path}, got ${res.status}`);
    }
  } finally {
    if (origPrev === undefined) {
      delete process.env.MCP_CLOUD_TOKEN_PREVIOUS;
    } else {
      process.env.MCP_CLOUD_TOKEN_PREVIOUS = origPrev;
    }
    await close();
  }
});
