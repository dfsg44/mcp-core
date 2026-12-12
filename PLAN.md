# PLAN.md — Unified Local-First Modular Python MCP Server

## 1. Final Architecture

This project consolidates multiple standalone MCP servers (desktop control, browser automation, and JARKOS project/memory/tasks) into **one modular, local-first Python MCP server** (`mcp_server/`) with an optional React + Express control plane (`server.ts`, `src/`).

```text
+-----------------------------------------------------------------------------+
| MCP Clients (Claude / IDE / CLI) & Optional Control Web UI (127.0.0.1:3000) |
+--------------------------------------+--------------------------------------+
                                       | Authorization: Bearer <MCP_CLOUD_TOKEN>
                                       v
+-----------------------------------------------------------------------------+
| mcp_server/server.py — Unified Transport (stdio / HTTP+SSE on 127.0.0.1)    |
|  - Constant-time SHA-256 Bearer auth (with MCP_CLOUD_TOKEN_PREVIOUS)        |
|  - Per-tool & per-client sliding window rate limiter (429 / JSON-RPC err)   |
|  - Strict JSON schema validation & structured JSON errors                   |
|  - Redacted audit logging (no secrets, tokens, or raw sensitive payloads)   |
|  - Build mode & domain flags: public (M1 read-only only) | cloud | local    |
+--------------------------------------+--------------------------------------+
                                       |
         +-----------------------------+-----------------------------+
         |                             |                             |
         v                             v                             v
+------------------+        +--------------------+        +--------------------+
| mcp_server/      |        | mcp_server/        |        | mcp_server/        |
| storage.py       |        | schemas.py         |        | modules/           |
| (SQLite Single   |        | (Strict input      |        |  - m1_core.py      |
|  Source of Truth)|        |  schemas &         |        |  - m2_device.py    |
|  + legacy JSON/  |        |  structured errors)|        |  - m3_browser.py   |
|    MD importer   |        |                    |        |  - m4_business.py  |
+------------------+        +--------------------+        |  - m5_desktop.py   |
                                                          +--------------------+
```

### Core Security & Governance Invariants
1. **Fail-Closed Auth & Loopback Binding**: HTTP/SSE endpoints bind `127.0.0.1` by default (`HOST` / `DAEMON_HOST` / `PORT` / `DAEMON_PORT`) and reject unauthenticated requests on every route except minimal `/health` with `401`.
2. **Read-Only Default Accounts**: Operator accounts default strictly to `read_only` capabilities until explicitly approved.
3. **One SQLite Source of Truth**: `mcp_server/db_manager.py` (+ modular `storage` helpers) owns memory, tasks, missions, approvals queue, checkpoints, lessons, accounts, service registry metadata (explicitly registry-only), drafts, and audit logs. Connections always close via `@contextmanager`.
4. **Public Build Isolation**: Setting `MCP_BUILD_MODE=public` forces M2–M5 disabled and restricts M1 strictly to read-only tools.
5. **Approval Queue Enforcement**: High-risk actions (non-allowlisted device commands, browser form submit/login/purchase/publish, content publishing/sending/job applications/paid actions) create an `approvals` record (`pending`) and do **not** execute until explicitly approved (`approved`).
6. **Honest Naming**: Any stub, draft-only helper, or database-only registry (such as `service_registry_update`, `youtube_prepare_upload_draft`, `freelance_draft_proposal`) is explicitly named and typed as draft/registry/stub without faking live side effects.

---

## 2. Module List & Configuration Flags

| Module | File | Default Flag | Enabled In Modes |
| :--- | :--- | :--- | :--- |
| Core Runtime / Auth / Schemas / Audit | `mcp_server/config.py`, `mcp_server/schemas.py`, `mcp_server/security.py`, `mcp_server/db_manager.py`, `mcp_server/server.py` | Always active | `public`, `cloud`, `local` |
| **M1: Core (JARKOS)** | `mcp_server/modules/m1_core.py` | `MCP_ENABLE_M1=true` | `public` (read-only subset), `cloud`, `local` |
| **M2: Device** | `mcp_server/modules/m2_device.py` | `MCP_ENABLE_M2=true`, `MCP_ENABLE_TERMINAL=false` | `cloud` (no terminal), `local` (terminal off unless `MCP_ENABLE_TERMINAL=true`); excluded in `public` |
| **M3: Browser** | `mcp_server/modules/m3_browser.py` | `MCP_ENABLE_M3=false` (flag-controlled) | `cloud` / `local` when `MCP_ENABLE_M3=true`; excluded in `public` |
| **M4: Content & Business** | `mcp_server/modules/m4_business.py` | `MCP_ENABLE_M4=false` (flag-controlled) | `cloud` / `local` when `MCP_ENABLE_M4=true`; excluded in `public` |
| **M5: Optional Desktop Control** | `mcp_server/modules/m5_desktop.py` | `MCP_ENABLE_M5_DESKTOP=false` (strictly off by default) | `local` only when `MCP_ENABLE_M5_DESKTOP=true`; excluded in `public` & `cloud` |

---

## 3. Complete Tool Catalog (Name, Description, Risk Level)

### M1: Core (`m1_core.py`)
| Tool Name | One-Line Description | Risk Level |
| :--- | :--- | :--- |
| `memory_set` | Store or update a persistent key/value fact in SQLite JARVIS/JARKOS memory. | `write` |
| `memory_get` | Recall stored memory facts filtered by account email or key prefix. | `read` |
| `memory_delete` | Delete a specific key from persistent SQLite memory. | `destructive` |
| `task_add` | Create a tracked task with priority, project tag, and status in SQLite. | `write` |
| `task_list` | List tracked tasks filtered by status or project. | `read` |
| `task_complete` | Mark an existing task as completed with optional outcome notes. | `write` |
| `task_plan_mission` | Break down a goal into ordered mission subtasks stored in SQLite. | `write` |
| `approval_request` | Queue a sensitive action for explicit human operator approval before execution. | `write` |
| `approval_list` | List pending, approved, or rejected approval queue entries. | `read` |
| `session_checkpoint_save` | Save a resumable session checkpoint with state summary and next step. | `write` |
| `session_checkpoint_get` | Retrieve the latest or recent saved session resume checkpoints. | `read` |
| `session_checkpoint_ack` | Acknowledge and mark a saved session checkpoint as resumed/consumed. | `write` |
| `lesson_add` | Record a post-task engineering/operational lesson in SQLite. | `write` |
| `lesson_list` | List recorded lessons learned ordered by recency. | `read` |
| `daily_summary_radar` | Generate a unified read-only radar summary of tasks, approvals, checkpoints, and lessons. | `read` |
| `import_legacy_exports` | Import JSON or Markdown exports from legacy JARKOS/memory/task tools into SQLite. | `write` |
| `account_open` | Open or switch an operator account (defaults strictly to read-only capabilities). | `write` |
| `logs_tail` | Retrieve recent redacted audit and security log entries from SQLite. | `read` |

### M2: Device (`m2_device.py`) — Excluded in `public`
| Tool Name | One-Line Description | Risk Level |
| :--- | :--- | :--- |
| `device_fs_list` | List files and directories strictly inside configured allowed filesystem roots. | `read` |
| `device_fs_read` | Read UTF-8 file contents strictly inside configured allowed filesystem roots. | `read` |
| `device_fs_write` | Write or overwrite a file strictly inside configured allowed filesystem roots. | `write` |
| `device_fs_move` | Move or rename a file/directory within configured allowed filesystem roots. | `write` |
| `device_fs_delete` | Delete a file or subdirectory inside configured allowed filesystem roots (never root itself). | `destructive` |
| `device_process_list` | Inspect top running OS processes with PID, state, and memory consumption. | `read` |
| `device_system_metrics` | Read live CPU, memory, disk, OS, Python, and uptime telemetry. | `read` |
| `device_terminal_run` | Run an allowlisted non-shell command (`shell=False`, timeout); non-allowlisted commands queue an approval request and block execution. | `destructive` |
| `service_registry_list` | List SQLite service registry metadata rows (database records only). | `read` |
| `service_registry_update` | Update a service status row in the SQLite registry database only (does not control OS services). | `write` |

### M3: Browser (`m3_browser.py`) — Excluded in `public`
| Tool Name | One-Line Description | Risk Level |
| :--- | :--- | :--- |
| `browser_navigate` | Navigate an active browser tab strictly to a URL matching the configured domain allowlist. | `read` |
| `browser_snapshot` | Capture an accessible DOM/text snapshot of the current allowlisted page. | `read` |
| `browser_click` | Click a non-sensitive UI element; blocks form submit/login/purchase/publish unless approved. | `write` |
| `browser_type` | Type text into a target field on an allowlisted page (redacts secrets in logs). | `write` |
| `browser_screenshot` | Capture a PNG screenshot saved safely inside the workspace artifacts directory. | `read` |
| `browser_tabs` | List, open (allowlisted URL), switch, or close managed browser tabs. | `read` |

### M4: Content & Business (`m4_business.py`) — Excluded in `public`
| Tool Name | One-Line Description | Risk Level |
| :--- | :--- | :--- |
| `youtube_draft_bundle` | Generate and save structured YouTube script, title, description, and SEO tag drafts in SQLite. | `write` |
| `youtube_prepare_upload_draft` | Prepare an offline YouTube upload draft record and queue a mandatory approval request (never uploads/publishes unapproved). | `write` |
| `freelance_notes_save` | Save job search notes, client criteria, and rate benchmarks into SQLite. | `write` |
| `freelance_notes_list` | List saved freelance job search notes and saved project drafts. | `read` |
| `freelance_proposal_draft` | Create a per-project proposal draft; sending/applying creates a pending approval request and blocks until approved. | `write` |
| `digital_product_plan` | Analyze market positioning, pricing tiers, and marketing plan drafts saved as local SQLite records. | `write` |
| `business_execute_approved_action` | Execute/dispatch a staged M4 publish/apply/pay draft only after verifying an `approved` queue entry. | `destructive` |

### M5: Optional Desktop Control (`m5_desktop.py`) — Strictly Off by Default (`MCP_ENABLE_M5_DESKTOP=false`)
| Tool Name | One-Line Description | Risk Level |
| :--- | :--- | :--- |
| `desktop_screenshot` | Capture a desktop screenshot via system utility into workspace artifacts when M5 is explicitly enabled. | `read` |
| `desktop_click` | Dispatch a mouse click at screen coordinates via `xdotool` (`shell=False`) when M5 is explicitly enabled. | `destructive` |
| `desktop_type` | Dispatch keyboard text input via `xdotool` (`shell=False`, redacted logs) when M5 is explicitly enabled. | `destructive` |

*(Backward-compatible tool aliases retained in `m1_core`/`m2_device` for the existing Express control UI and prior security tests: `fs_list_dir`, `fs_read_file`, `fs_write_file`, `fs_delete_path`, `db_list_tables`, `db_preview_table`, `service_list`, `system_metrics`, `system_processes`, `memory_remember`, `memory_recall`, `jarvis_diagnostic`.)*

---

## 4. Test Plan

1. **Core Security & HTTP Gateway (`tests_py/test_core_security.py` + `mcp_server/test_security.py`)**:
   - Missing or invalid Bearer token returns `401` on `/mcp`, `/sse`, and every protected route before any tool runs.
   - `MCP_BUILD_MODE=public` exposes **only** M1 read-only tools and excludes M2–M5 completely (`PermissionError` / unknown tool if invoked).
   - Invalid schema inputs return structured JSON-RPC/tool errors without tracebacks.
   - Per-tool rate limiter blocks bursts cleanly.
   - Audit logs record every call and redact `token`, `secret`, `password`, `authorization`, `api_key`, `content`, and `Bearer ...`.
2. **M1 Core Tests (`tests_py/test_m1_core.py`)**:
   - Memory CRUD, task add/list/complete/`task_plan_mission`, approval lifecycle (`request` -> `list` -> `approve`/`reject`), session checkpoints (`save`/`get`/`ack`), lessons, `daily_summary_radar`.
   - Legacy JSON & Markdown importer reads sample legacy tool exports idempotently into SQLite.
   - SQLite connections close via `@contextmanager`.
3. **M2 Device Tests (`tests_py/test_m2_device.py`)**:
   - Allowed-roots enforcement refuses `../` traversal, symlink escapes, and paths outside configured `MCP_ALLOWED_ROOTS` across list/read/write/move/delete.
   - `device_terminal_run` is OFF by default (`MCP_ENABLE_TERMINAL=false`), never uses `shell=True` (verified via mock/source assertions), enforces timeout, runs allowlisted commands only, and for non-allowlisted commands queues an `approval_request` instead of executing (and blocks `rm -rf`, `mkfs`, `dd` outright).
4. **M3 Browser Tests (`tests_py/test_m3_browser.py`)**:
   - Refuses non-allowlisted domains (`https://evil.example.com`) and dangerous schemes (`file://`, `javascript:`).
   - Enforces approval gate before any form submit, login, purchase, or publish action (`pending` approval created; execution blocked until approved).
   - Snapshot, navigate, type, click, screenshot, and tabs validation & backend adapter tests.
5. **M4 Content & Business Tests (`tests_py/test_m4_business.py`)**:
   - Draft creation works offline (`youtube_draft_bundle`, `freelance_notes_save`, `digital_product_plan`).
   - Any publish/upload-send/apply/pay step creates a pending approval and is **blocked** until a **human** approves it via the CLI (`server.py approve <id>`, token-gated, TTY only). Models cannot approve.
6. **M5 Desktop Tests (`tests_py/test_m5_desktop.py`)**:
   - Strictly disabled by default (`MCP_ENABLE_M5_DESKTOP=false`) and excluded in `public`/`cloud` modes.
   - When enabled, uses `xdotool` with `shell=False` argv arrays (verified via `subprocess.run` mock) and logs without leaking typed text.
7. **Full Stack Regression (`npm test`, `npm run lint`, `npm run build`)**:
   - All TypeScript tests (including automatic 401 enumeration across all Express `/api/*` routes) and Python tests pass together.

---

## 5. Exact Order of Work

1. **STEP 1**: Write `PLAN.md` and `PROGRESS.md` in project root.
2. **STEP 2 — Core Modular Scaffold & M1 (`core` + `db_manager.py` / `config.py` / `schemas.py` / `audit.py` / `modules/m1_core.py`)**:
   - Build config flags, schema validator, structured error types, per-tool rate limiter, M1 persistence schema & importer, wire into modular dispatcher, update README & run M1 + core tests, update `PROGRESS.md`.
3. **STEP 2 — M2 (`modules/m2_device.py`)**:
   - Multi-root allowed filesystem sandbox (list/read/write/move/delete), process list, metrics, non-shell allowlisted terminal tool (OFF by default, timeout, approval queue for non-allowlisted commands), test & update README/`PROGRESS.md`.
4. **STEP 2 — M3 (`modules/m3_browser.py`)**:
   - Playwright (Python sync API, persistent isolated profile) browser engine with strict domain allowlist and mandatory approval gate before form submit/login/purchase/publish, test & update README/`PROGRESS.md`.
5. **STEP 2 — M4 (`modules/m4_business.py`)**:
   - YouTube drafts + approval-gated upload draft, freelance notes & proposal drafts, digital products analyzer/planner, approval-gated dispatch guard, test & update README/`PROGRESS.md`.
6. **STEP 2 — M5 (`modules/m5_desktop.py`)**:
   - Flag-gated (`MCP_ENABLE_M5_DESKTOP=false` default) `xdotool`/screenshot wrapper (`shell=False`, no typed secrets logged), test & update README/`PROGRESS.md`.
7. **STEP 3 — Final Integration, Public Build Verification & CI**:
   - Run full Python test suite, TypeScript `npm test`, `npm run lint`, `compile_applet`, `.github/workflows/ci.yml` check, update `PROGRESS.md` and report exact counts.


## Update: human-only approvals, bootstrap tools, terminal arg policy
- `approval_approve`/`approval_reject` removed from MCP; decisions go through `approver.py` (CLI, TTY + token hash `MCP_APPROVER_TOKEN_SHA256`).
- Approvals follow a strict state machine (pending -> approved/rejected, approved -> consumed once); no replay.
- New read-only tools: `capabilities_check`, `session_start` (also in the public build).
- `device_terminal_run`: argument policy (no interpreter flags, read-only git subcommands, no `find -exec`, paths confined to allowed roots), secret env vars scrubbed from child processes.
