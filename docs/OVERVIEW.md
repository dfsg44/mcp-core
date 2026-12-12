# MCP Core — Overview

A local-first, modular MCP server (Python) with a TypeScript proxy.
It gives an AI client tools for memory, tasks, approvals, device access, browser automation and content drafts, behind a bearer token.

![Architecture](images/architecture.svg)

## Modules and tools

| Module | Purpose | Tools (risk) | Default |
|---|---|---|---|
| **M1 Core** | Memory, tasks, approvals queue, resume checkpoints, lessons, diagnostics, legacy import | `memory_*`, `task_*`, `approval_request/list`, `capabilities_check`, `session_start`, `session_checkpoint_*`, `lesson_*`, `daily_summary_radar`, `import_legacy_exports`, `account_open`, `logs_tail`, `db_list_tables`, `db_preview_table`, `jarvis_diagnostic` | on |
| **M2 Device** | Files inside allowed roots, process list, metrics, allowlisted command runner, service registry (record only) | `device_fs_*`, `device_process_list`, `device_system_metrics`, `device_terminal_run` (destructive), plus legacy aliases `fs_*`, `system_*`, `service_*` | on, terminal off |
| **M3 Browser** | Persistent isolated Chrome profile; ref-based snapshot, auto-wait click/type with fallbacks, batch steps (`browser_run_steps`), page diagnostics (`browser_diagnose`), screenshot, tabs | `browser_*` (approval only for payment/delete/publish-send clicks and credential/payment form submits; password/card/OTP fields are never typed by the model) | off |
| **M4 Business** | Offline drafts for YouTube, freelance and digital products | `youtube_*`, `freelance_*`, `digital_product_plan`, `business_execute_approved_action` | off |
| **M5 Desktop** | Optional screenshot/click/type | `desktop_*` | off |

Risk levels: `read`, `write`, `destructive`. Public builds expose only M1 read-only tools (`MCP_BUILD_MODE=public`).

## Security model

- Bearer token (`MCP_CLOUD_TOKEN`) on `/mcp`, `/sse` and every `/api` route; the Python daemon also rejects unauthenticated calls.
- Binds to `127.0.0.1` by default.
- Per-tool rate limit (`MCP_TOOL_RATE_LIMIT`), strict input schemas, redacted audit log.
- Sensitive actions (publish, apply, send, pay, form submit) are queued in an approvals table and consumed once.
- **Human-only approvals:** there are no approve/reject MCP tools. A human runs `python3 mcp_server/server.py approver-init` once, exports only the token hash (`MCP_APPROVER_TOKEN_SHA256`), then uses `pending` / `approve <id>` / `reject <id>` in an interactive terminal (token via getpass, TTY required). Approvals are a strict state machine and single-use.
- **Terminal policy:** allowlisted binaries still get argument checks (no `python3 -c/-m`, read-only `git` subcommands only, no `find -exec/-delete`, shells/`env`/`xargs` always blocked, path arguments confined to allowed roots); secret-looking env vars are stripped from child processes.
- External publishing is a stub: M4 returns drafts, not live posts.

## Known limitations (work in progress)

- No HTTP dashboard endpoint for approvals yet (CLI only).
- Browser sensitivity detection is heuristic (button text + form contents). Browser runs in its own profile (`~/.mcp_browser_profile`, override `MCP_BROWSER_PROFILE_DIR`); log in once yourself with `MCP_BROWSER_HEADLESS=false`. Allowlist `*` works in local mode only. Redirect hops are not routed by Playwright, so a post-action guard resets the page to `about:blank` if it lands outside the allowlist.
- Imported legacy data is stored as data; downstream consumers must keep treating it as untrusted text.
- Approver token hash is read from the environment; rotate by re-running `approver-init`.

See `PLAN.md`, `PROGRESS.md`, `SECURITY.md` for details.
