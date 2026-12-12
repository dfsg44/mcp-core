#!/usr/bin/env bash
# One-command human approvals dashboard. Run it yourself in a terminal; the token never leaves your head.
set -euo pipefail
cd "$(dirname "$0")"
read -rsp "Choose/enter approver token (hidden, 20+ chars): " T; echo
[ "${#T}" -ge 20 ] || { echo "Too short (need 20+ chars)."; exit 1; }
export MCP_APPROVER_TOKEN_SHA256="$(printf %s "$T" | sha256sum | cut -d' ' -f1)"
unset T
(sleep 1; xdg-open "http://127.0.0.1:8931" >/dev/null 2>&1 || true) &
exec python3 mcp_server/server.py approvals-ui
