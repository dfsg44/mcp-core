# Security Policy

## Authentication & Authorization Architecture

- **Unified Fail-Closed Bearer Auth**: In `cloud` (default) and `public` modes, **every** `/api/*` endpoint as well as `/mcp` and `/sse` (in both the Express gateway and Python daemon) requires `Authorization: Bearer <MCP_CLOUD_TOKEN>` validated with constant-time SHA-256 digest comparison.
- **Minimal Public Health Endpoint**: Only `GET /health` is unauthenticated and returns `{ ok, status, mode, authRequired }` with no telemetry, database records, or secrets.
- **Loopback Binding by Default**: Both Node (`HOST`, `PORT`) and Python (`DAEMON_HOST`, `DAEMON_PORT`) bind to `127.0.0.1` by default and only bind `0.0.0.0` when explicitly configured.
- **Build Isolation**:
  - `MCP_BUILD_MODE=public`: Exposes 9 strictly read-only MCP tools; disables file writes, DB mutations, account/memory mutations, AI endpoints, shell execution, and raw SQL.
  - `MCP_BUILD_MODE=cloud` (default): Exposes 15 cloud-safe tools. `terminal_execute` and `db_query` are completely omitted/disabled.
  - `MCP_BUILD_MODE=local`: Personal local JARVIS mode; shell/raw SQL remain disabled unless `MCP_ENABLE_LOCAL_EXEC=true` on loopback (`127.0.0.1`/`::1`).
- **Least-Privilege Accounts**: New operator accounts default strictly to `read_only` (4 read-only capabilities). Write/admin capabilities require explicit confirmation (`confirmApproval: true`).
- **Registry-Only Service Status**: `service_registry_update` and `/api/services/registry` update rows in the SQLite `services` table only (`recordOnly: true`); they never start or stop OS daemons.
- **Rate Limiting, Body Limits & Input Validation**: All `/api/*` routes, `/api/ai/*`, and `/mcp` enforce per-IP+token-hash rate limits, strict request payload byte caps, and `zod` input validation.
- **Audit Logging Without Secrets**: Every `tools/call` emits a sanitized row in `audit_logs` with sensitive keys (`token`, `secret`, `password`, `authorization`, `content`, `value`) redacted.

## Token Rotation Procedure

1. Generate a new 256-bit token:
   ```bash
   python3 -c "import secrets; print(secrets.token_hex(32))"
   ```
2. For zero-downtime rollover, set `MCP_CLOUD_TOKEN_PREVIOUS` to the retiring token and `MCP_CLOUD_TOKEN` to the new token, then restart the server and Python daemon.
3. Update MCP clients (`mcp.json`) and operators with the new token.
4. Unset `MCP_CLOUD_TOKEN_PREVIOUS` and restart so the old token is permanently rejected (`401`).

## Reporting a Vulnerability

Please report suspected security issues privately to the maintainer without including live tokens or production credentials in issue trackers.
