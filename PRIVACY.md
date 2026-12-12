# Privacy Notice

## Data Handled Locally
- Operator account records (`accounts`), SQLite service registry metadata (`services`), long-term assistant preferences (`jarvis_memory`), and redacted tool-call audit logs (`audit_logs`) are stored locally in the SQLite database configured by `MCP_DB_PATH` (default: `data/mcp_system.db`).
- No authentication token (`MCP_CLOUD_TOKEN`) is stored in browser `localStorage` or `sessionStorage`; the UI holds session tokens strictly in React memory and clears them on reload or session lock.
- Audit logs redact sensitive keys (`token`, `secret`, `password`, `authorization`, `api_key`, `content`, `value`) and mask `Bearer` headers before storage.

## External AI Processing (Gemini API)
- When an authenticated operator runs commands on `/api/ai/execute` or `/api/ai/speak` (available in `cloud` and `local` modes), the prompt, account preferences, and authorized non-secret tool outputs are sent server-side to the Google Gemini API using `GEMINI_API_KEY`.
- `GEMINI_API_KEY` and `MCP_CLOUD_TOKEN` remain exclusively on the server and are never exposed to the browser or sent inside model tool arguments.
- In `MCP_BUILD_MODE=public`, interactive AI endpoints and memory writes are disabled (`403`) so zero prompts or personal memory leave the server.
