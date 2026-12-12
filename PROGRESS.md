# PROGRESS.md — Resume Checkpoint

**Last Updated**: 2026-12-12T05:24:00Z  
**Current Active Step**: ALL STEPS COMPLETE (`STEP 1` through `STEP 3`)  
**Exact Next Step**: Ready for local operator use (`python3 mcp_server/server.py --check` or `npm run dev`). No remaining todo items.

---

## Checklist

- [x] **STEP 1** (`done`): Read workspace layout, inspect existing server/security setup, create `PLAN.md` and `PROGRESS.md`.
- [x] **STEP 2.1 — M1 Core** (`done`): Config flags (`config.py`), strict input schemas & structured errors (`schemas.py`), redacted audit logger & per-tool rate limiter (`audit.py`), unified SQLite tables (`tasks`, `approvals`, `session_checkpoints`, `lessons`, `business_drafts` in `db_manager.py`), modular registry (`registry.py`), `modules/m1_core.py` + legacy JSON/Markdown importer, refactored `server.py`, unit tests (`test_m1_core.py`).
- [x] **STEP 2.2 — M2 Device** (`done`): `modules/m2_device.py` with multi-root allowed FS (`list`/`read`/`write`/`move`/`delete`), process list, metrics, non-shell allowlisted `device_terminal_run` (OFF by default, `shell=False`, timeout, approval gate for non-allowlisted), SQLite registry (`recordOnly=True`), removed `shell=True` from `system_bridge.py`, unit tests (`test_m2_device.py`).
- [x] **STEP 2.3 — M3 Browser** (`done`): `modules/m3_browser.py` (`browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_screenshot`, `browser_tabs`) enforcing domain allowlist and approval gate before form submit/login/purchase/publish; unit tests (`test_m3_browser.py`).
- [x] **STEP 2.4 — M4 Content & Business** (`done`): `modules/m4_business.py` (`youtube_draft_bundle`, `youtube_prepare_upload_draft`, `freelance_notes_save`, `freelance_notes_list`, `freelance_proposal_draft`, `digital_product_plan`, `business_execute_approved_action`) enforcing offline drafts and approval blocks on publish/apply/send/pay; unit tests (`test_m4_business.py`).
- [x] **STEP 2.5 — M5 Optional Desktop Control** (`done`): `modules/m5_desktop.py` (`desktop_screenshot`, `desktop_click`, `desktop_type`) strictly behind `MCP_ENABLE_M5_DESKTOP=false` default flag (`shell=False`, local mode only); unit tests (`test_m5_desktop.py`).
- [x] **STEP 3 — Public Build Separation, Docs & Full Verification** (`done`): Verified `MCP_BUILD_MODE=public` excludes M2–M5 cleanly (exposing M1 read-only tools only), updated `README.md`, `mcp_server/README.md`, `.env.example`, `.github/workflows/ci.yml`, compiled & linted TypeScript/Vite, ran all Python and TypeScript test suites cleanly.

---

## Files Touched
- `PLAN.md`, `PROGRESS.md`
- `README.md`, `mcp_server/README.md`, `.env.example`, `.github/workflows/ci.yml`
- `mcp_server/config.py`, `mcp_server/schemas.py`, `mcp_server/audit.py`, `mcp_server/registry.py`, `mcp_server/db_manager.py`, `mcp_server/server.py`, `mcp_server/system_bridge.py`
- `mcp_server/modules/__init__.py`, `mcp_server/modules/base.py`, `mcp_server/modules/m1_core.py`, `mcp_server/modules/m2_device.py`, `mcp_server/modules/m3_browser.py`, `mcp_server/modules/m4_business.py`, `mcp_server/modules/m5_desktop.py`
- `mcp_server/test_security.py`, `mcp_server/tests_py/__init__.py`, `mcp_server/tests_py/test_m1_core.py`, `mcp_server/tests_py/test_m2_device.py`, `mcp_server/tests_py/test_m3_browser.py`, `mcp_server/tests_py/test_m4_business.py`, `mcp_server/tests_py/test_m5_desktop.py`
- `src/server/app.ts`

---

## Test Results So Far
- `python3 -m unittest discover -s mcp_server -p "test*.py" -v`: **24 passed / 0 failed** (in 1.143s)
- `npm test`: **16 passed / 0 failed** (including 401 enumeration across all 29 protected Express routes: 27 `/api/*` + `/mcp` + `/sse`)
- `tsc --noEmit` (`npm run lint`) & `vite build` (`compile_applet`): **0 errors**
- `MCP_BUILD_MODE=public ... python3 mcp_server/server.py --check`: verified `m1_core: true`, `m2_device: false`, `m3_browser: false`, `m4_business: false`, `m5_desktop: false`, `terminal: false` (11 M1 read-only tools only).
- `MCP_BUILD_MODE=local MCP_ENABLE_M2=true MCP_ENABLE_M3=true MCP_ENABLE_M4=true MCP_ENABLE_M5_DESKTOP=true python3 mcp_server/server.py --check`: verified all M1–M5 modules enabled (`terminal: false` by default unless `MCP_ENABLE_TERMINAL=true`).

---

## Known Problems / Notes
- On hosts without `xdotool` or `scrot` installed (such as headless containers), M5 tools return structured error `DESKTOP_TOOL_UNAVAILABLE` (`503`) cleanly when `MCP_ENABLE_M5_DESKTOP=true` is enabled.
- `M4` external publish/apply/pay execution (`business_execute_approved_action`) verifies & consumes SQLite approval records and returns an honest draft/adapter-stub state (`adapterStub: true`) rather than claiming live third-party OAuth/payment execution.


## Maintainer update (post-M5 hardening)
- [x] Human-only approvals (CLI + token hash), state machine, replay blocked.
- [x] `capabilities_check` + `session_start` bootstrap tools.
- [x] Terminal argument policy + scrubbed child env.
- [x] Removed committed `__pycache__`.
- Tests: `python3 -m unittest discover -s mcp_server -p "test*.py"` -> 41 passed.
- [x] M3 rewritten on Playwright's Python API (`m3_engine.py` worker thread + persistent profile): fast snapshot with refs, auto-wait/auto-scroll click fallbacks, `browser_fill_form`, `browser_run_steps`, `browser_diagnose`; secret fields blocked; real-Chrome e2e tests (`test_m3_browser.py`).
- [x] Fixed allowlist bypass via HTTP redirects (post-action guard).
- [x] Local approvals dashboard (`server.py approvals-ui`): loopback only, token header (hash-verified), Host/Origin/CSRF checks, lockout, TTY-only start, not an MCP tool.
- Open: JARKOS import hardening review / `~/.jarkos_brain` migration script.
