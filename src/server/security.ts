import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { BuildMode } from '../lib/mcp-policy';

export function resolveBuildMode(env: NodeJS.ProcessEnv = process.env): BuildMode {
  const mode = (env.MCP_BUILD_MODE || 'cloud').trim().toLowerCase();
  if (mode === 'local') return 'local';
  if (mode === 'public' || mode === 'public-readonly') return 'public';
  return 'cloud';
}

export function isLocalOnlyBuild(env: NodeJS.ProcessEnv = process.env): boolean {
  const mode = resolveBuildMode(env);
  const localFlag = (env.MCP_ENABLE_LOCAL_EXEC || 'false').trim().toLowerCase();
  return mode === 'local' && localFlag === 'true';
}

export function isPublicReadOnlyBuild(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveBuildMode(env) === 'public';
}

export function isLoopbackHost(host: string): boolean {
  const clean = host.trim().toLowerCase();
  return clean === '127.0.0.1' || clean === '::1' || clean === 'localhost';
}

export interface ListenConfig {
  host: string;
  port: number;
  daemonHost: string;
  daemonPort: number;
}

function readCliFlag(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < argv.length) {
    return argv[idx + 1];
  }
  const eqPrefix = `${flag}=`;
  const eqArg = argv.find((arg) => arg.startsWith(eqPrefix));
  return eqArg ? eqArg.slice(eqPrefix.length) : undefined;
}

function parsePortValue(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
    return parsed;
  }
  return fallback;
}

/**
 * Resolves network binding from CLI flags / env vars.
 * Defaults strictly to 127.0.0.1 for both app and Python daemon;
 * only binds 0.0.0.0 when explicitly requested via HOST / DAEMON_HOST or CLI args.
 */
export function parseListenConfig(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): ListenConfig {
  const cliHost = readCliFlag(argv, '--host');
  const cliPort = readCliFlag(argv, '--port');

  const host = (cliHost ?? env.HOST ?? '127.0.0.1').trim() || '127.0.0.1';
  const port = parsePortValue(cliPort ?? env.MCP_APP_PORT ?? env.PORT, 3000);
  const daemonHost = (env.DAEMON_HOST ?? '127.0.0.1').trim() || '127.0.0.1';
  const daemonPort = parsePortValue(env.DAEMON_PORT ?? env.MCP_PORT, 8765);

  return { host, port, daemonHost, daemonPort };
}

export function resolveCloudToken(env: NodeJS.ProcessEnv = process.env): string {
  const configured = (env.MCP_CLOUD_TOKEN || '').trim();
  if (configured.length >= 16) {
    return configured;
  }
  return crypto.randomBytes(24).toString('hex');
}

export function resolveAcceptedTokens(
  primaryToken: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const tokens: string[] = [];
  if (primaryToken && primaryToken.trim().length > 0) {
    tokens.push(primaryToken.trim());
  }
  const previous = (env.MCP_CLOUD_TOKEN_PREVIOUS || '').trim();
  if (previous.length >= 16 && !tokens.includes(previous)) {
    tokens.push(previous);
  }
  return tokens;
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export function tokenFingerprint(authHeader: string | undefined): string {
  if (!authHeader) return 'anon';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match || !match[1]) return 'anon';
  return crypto.createHash('sha256').update(match[1].trim(), 'utf8').digest('hex').slice(0, 12);
}

export function verifyBearerToken(
  authHeader: string | undefined,
  expectedToken: string | string[] | undefined,
): { authorized: boolean; reason?: string } {
  const candidates = (Array.isArray(expectedToken) ? expectedToken : [expectedToken])
    .map((t) => (t || '').trim())
    .filter((t) => t.length > 0);

  if (candidates.length === 0) {
    return { authorized: false, reason: 'Server bearer token is not configured' };
  }
  if (!authHeader) {
    return { authorized: false, reason: 'Missing Authorization header' };
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match || !match[1]) {
    return { authorized: false, reason: 'Malformed Bearer token header' };
  }
  const provided = match[1].trim();
  if (!provided) {
    return { authorized: false, reason: 'Empty Bearer token' };
  }
  const providedDigest = sha256(provided);
  let matched = false;
  for (const candidate of candidates) {
    if (crypto.timingSafeEqual(providedDigest, sha256(candidate))) {
      matched = true;
    }
  }
  if (!matched) {
    return { authorized: false, reason: 'Invalid Bearer token' };
  }
  return { authorized: true };
}

export function requireBearerAuthMiddleware(
  getExpectedTokens: () => string | string[] | undefined,
  shouldEnforce: () => boolean = () => true,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!shouldEnforce()) {
      next();
      return;
    }
    const check = verifyBearerToken(req.header('authorization'), getExpectedTokens());
    if (!check.authorized) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="mcp-core"');
      res.status(401).json({
        ok: false,
        jsonrpc: '2.0',
        id: (req.body as { id?: unknown } | undefined)?.id ?? null,
        error: {
          code: -32001,
          message: `Unauthorized: ${check.reason || 'Bearer token required'}`,
        },
      });
      return;
    }
    next();
  };
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  jsonRpcError?: boolean;
}

export function createRateLimiter(options: RateLimiterOptions) {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const tokenHash = tokenFingerprint(req.header('authorization'));
    const key = `${options.keyPrefix}:${ip}:${tokenHash}`;

    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    if (bucket.count > options.maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      if (options.jsonRpcError) {
        res.status(429).json({
          jsonrpc: '2.0',
          id: (req.body as { id?: unknown } | undefined)?.id ?? null,
          error: {
            code: -32029,
            message: 'Too Many Requests: rate limit exceeded',
          },
        });
        return;
      }
      res.status(429).json({
        ok: false,
        error: 'تم تجاوز الحد المسموح به للطلبات مؤقتاً (Rate limit exceeded). يرجى الانتظار قليلاً.',
        retryAfterSeconds,
      });
      return;
    }

    // Periodic cleanup of expired buckets to keep memory bounded
    if (buckets.size > 1000) {
      for (const [k, b] of buckets.entries()) {
        if (now >= b.resetAt) buckets.delete(k);
      }
    }

    next();
  };
}

const SENSITIVE_KEY_RE = /token|secret|password|authorization|bearer|api_?key|credential|content|value/i;

export function sanitizeAuditMetadata(input: Record<string, unknown> = {}): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      sanitized[key] = '[REDACTED]';
    } else if (typeof val === 'string') {
      sanitized[key] = val.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]').slice(0, 120);
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      sanitized[key] = val;
    } else if (Array.isArray(val)) {
      sanitized[key] = `[array:${val.length}]`;
    } else if (val && typeof val === 'object') {
      sanitized[key] = '[object]';
    }
  }
  return sanitized;
}
