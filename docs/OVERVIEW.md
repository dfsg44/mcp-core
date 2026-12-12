# MCP Core — Overview

A local-first, modular MCP server (Python) with a TypeScript proxy.
It gives an AI client tools for memory, tasks, approvals, device access, browser automation and content drafts, behind a bearer token.

![Architecture](images/architecture.svg)

## Modules and tools

| Module | Purpose | Tools (risk) | Default |
|---|---|---|---|
| **M1 Core** | Memory, tasks, approvals queue, resume checkpoints, lessons, diagnostics, legacy import | `memory_*`, `task_*`, `approval_*`, `session_checkpoint_*`, `lesson_*`, `daily_summary_radar`, `import_legacy_exports`, `account_open`, `logs_tail`, `db_list_tables`, `db_preview_table`, `jarvis_diagnostic` | on |
| **M2 Device** | Files inside allowed roots, process list, metrics, allowlisted command runner, service registry (record only) | `device_fs_*`, `device_process_list`, `device_system_metrics`, `device_terminal_run` (destructive), plus legacy aliases `fs_*`, `system_*`, `service_*` | on, terminal off |
| **M3 Browser** | Domain-allowlisted navigation, snapshot, click, type, screenshot, tabs | `browser_*` (click/type need approval for submit, login, purchase, publish) | off |
| **M4 Business** | Offline drafts for YouTube, freelance and digital products | `youtube_*`, `freelance_*`, `digital_product_plan`, `business_execute_approved_action` | off |
| **M5 Desktop** | Optional screenshot/click/type | `desktop_*` | off |

Risk levels: `read`, `write`, `destructive`. Public builds expose only M1 read-only tools (`MCP_BUILD_MODE=public`).

## Security model

- Bearer token (`MCP_CLOUD_TOKEN`) on `/mcp`, `/sse` and every `/api` route; the Python daemon also rejects unauthenticated calls.
- Binds to `127.0.0.1` by default.
- Per-tool rate limit (`MCP_TOOL_RATE_LIMIT`), strict input schemas, redacted audit log.
- Sensitive actions (publish, apply, send, pay, form submit) are queued in an approvals table and consumed once.
- External publishing is a stub: M4 returns drafts, not live posts.

## Known limitations (work in progress)

- `approval_approve` / `approval_reject` are currently exposed as MCP tools, so a connected model could approve its own requests. Planned fix: human-only approval channel (CLI/dashboard) with a separate token.
- The default command allowlist includes interpreters (`python3`, `git`); argument patterns are not yet restricted (e.g. `python3 -c`, `git -c`).
- No session bootstrap tool (`capabilities_check`) yet for new accounts or agents.
- Browser form detection is heuristic.

See `PLAN.md`, `PROGRESS.md`, `SECURITY.md` for details.
