# MCP Core Python — Unified Local-First Modular MCP Server

One modular, local-first Python 3.11+ Model Context Protocol server (`mcp_server/`) consolidating **JARKOS Core**, **Device Control**, **Browser Automation**, **Content & Business Helpers**, and **Optional Desktop Control** into a single SQLite-backed, bearer-authenticated platform with an Express + React control interface.

---

## Modular Architecture & Feature Flags

| Module | File | Env Flag (Default) | Scope |
| :--- | :--- | :--- | :--- |
| **M1 Core (JARKOS)** | `mcp_server/modules/m1_core.py` | `MCP_ENABLE_M1=true` | Memory (`set`/`get`/`delete`), tasks & `task_plan_mission`, approvals queue (`request`/`list`/`approve`/`reject`), session checkpoints (`save`/`get`/`ack`), lessons, `daily_summary_radar`, legacy JSON/Markdown importer, account & audit logs. |
| **M2 Device** | `mcp_server/modules/m2_device.py` | `MCP_ENABLE_M2=true`, `MCP_ENABLE_TERMINAL=false` | Filesystem (`list`/`read`/`write`/`move`/`delete`) strictly inside `MCP_ALLOWED_ROOTS`, process list, metrics, non-shell allowlisted `device_terminal_run` (OFF by default, `shell=False`, timeout, approval required off-allowlist), SQLite service registry (`recordOnly: true`). |
| **M3 Browser** | `mcp_server/modules/m3_browser.py` | `MCP_ENABLE_M3=false` | Playwright / `playwright-cli` (`navigate`, `snapshot`, `click`, `type`, `screenshot`, `tabs`) enforcing `MCP_BROWSER_ALLOWED_DOMAINS` and an explicit approval gate before form submit, login, purchase, or publish. |
| **M4 Business** | `mcp_server/modules/m4_business.py` | `MCP_ENABLE_M4=false` | YouTube helper (script/title/description/SEO drafts + draft-only upload queue), freelance notes & proposal drafts, digital product plans. Any publish/apply/send/pay action requires explicit approval. |
| **M5 Desktop** | `mcp_server/modules/m5_desktop.py` | `MCP_ENABLE_M5_DESKTOP=false` | Optional `xdotool` / screenshot automation (`shell=False`, local mode only, strictly OFF by default). |

---

## Build Modes & Public Read-Only Separation

| Mode (`MCP_BUILD_MODE`) | Behavior |
| :--- | :--- |
| `public` | **Excludes M2–M5 completely.** Exposes **only M1 read-only tools** (`memory_get`, `task_list`, `approval_list`, `session_checkpoint_get`, `lesson_list`, `daily_summary_radar`, `logs_tail`, `db_list_tables`, `db_preview_table`, `jarvis_diagnostic`); all writes, AI endpoints, device, browser, business, and desktop tools are blocked (`403` / `TOOL_DISABLED`). |
| `cloud` (default) | Runs M1 + M2 safe device/registry tools (`M3`/`M4` opt-in via flags; `M5` & `device_terminal_run` disabled unless explicitly configured). Legacy raw shell & raw SQL tools stay completely blocked. |
| `local` | Personal local-first server on `127.0.0.1`. `device_terminal_run` (still off by default, `shell=False`, allowlist + approval gate) and `M5` desktop require explicit opt-in flags. |

---

## Security Model, Authentication & Network Defaults

- **Fail-Closed Bearer Auth**: Every `/api/*` route, `/mcp`, and `/sse` requires `Authorization: Bearer ${MCP_CLOUD_TOKEN}` verified in constant time (SHA-256). Only minimal `GET /health` is unauthenticated.
- **Loopback Defaults**: `HOST` defaults to `127.0.0.1` (`PORT=3000`); Python daemon `DAEMON_HOST` defaults to `127.0.0.1` (`DAEMON_PORT=8765`). Set `0.0.0.0` explicitly only when intended.
- **Schema Validation, Rate Limits & Redacted Audit**: Every tool enforces strict JSON Schema validation (`schemas.py`), per-tool sliding rate limits (`MCP_TOOL_RATE_LIMIT`, default `60/min`), structured errors without tracebacks, and audit logs (`audit_logs`) that redact tokens, secrets, passwords, raw file content, and typed text.
- **Honest Registry & Draft Naming**: `service_registry_update` updates SQLite `services` rows only (`recordOnly: true`); `youtube_prepare_upload_draft`, `freelance_proposal_draft`, and `business_execute_approved_action` operate on offline drafts / approval-gated stubs without faking live uploads or payments.

---

## Quick Start

```bash
npm install
export HOST=127.0.0.1 PORT=3000 DAEMON_HOST=127.0.0.1 DAEMON_PORT=8765
export MCP_BUILD_MODE=local
export MCP_ENABLE_M2=true MCP_ENABLE_M3=true MCP_ENABLE_M4=true
export MCP_ENABLE_TERMINAL=false MCP_ENABLE_M5_DESKTOP=false
export MCP_CLOUD_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
npm run dev
```

Or run the standalone Python MCP server directly:

```bash
python3 mcp_server/server.py --check
python3 mcp_server/server.py --transport http --host 127.0.0.1 --port 8765
```

## Token Rotation

1. Generate a replacement token: `python3 -c 'import secrets; print(secrets.token_hex(32))'`.
2. Set `MCP_CLOUD_TOKEN_PREVIOUS` to the current token and `MCP_CLOUD_TOKEN` to the new token, then restart.
3. Update MCP clients with the new token.
4. Unset `MCP_CLOUD_TOKEN_PREVIOUS` and restart so the old token immediately returns `401`.

## Automated Tests

```bash
npm run lint
npm test
python3 -m unittest discover -s mcp_server -p "test*.py" -v
MCP_BUILD_MODE=public python3 mcp_server/server.py --check
```

See [PLAN.md](PLAN.md), [PROGRESS.md](PROGRESS.md), [SECURITY.md](SECURITY.md), [PRIVACY.md](PRIVACY.md), and [LICENSE](LICENSE) (MIT).

## Overview

![Architecture](docs/images/architecture.svg)

Modules, tools, security model and known limitations: [docs/OVERVIEW.md](docs/OVERVIEW.md).
