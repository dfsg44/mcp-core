#!/usr/bin/env bash
# Human approvals dashboard. First run: choose a token once (only its hash is stored). Next runs: no prompt.
#   ./approvals-ui.sh           start (opens the browser)
#   ./approvals-ui.sh --reset   choose a new token
set -euo pipefail
cd "$(dirname "$0")"
CFG="${XDG_CONFIG_HOME:-$HOME/.config}/mcp-approver"; HF="$CFG/token.sha256"
if [ "${1:-}" = "--reset" ]; then rm -f "$HF"; fi
if [ ! -s "$HF" ]; then
  mkdir -p "$CFG"; chmod 700 "$CFG"
  read -rsp "Choose approver token (hidden, 20+ chars; let Chrome save it when asked): " T; echo
  [ "${#T}" -ge 20 ] || { echo "Too short (need 20+ chars)."; exit 1; }
  (umask 077; printf %s "$T" | sha256sum | cut -d' ' -f1 > "$HF"); unset T
  echo "Token hash saved. Next time just run ./approvals-ui.sh"
fi
export MCP_APPROVER_TOKEN_SHA256="$(cat "$HF")"
(sleep 1; xdg-open "http://127.0.0.1:8931" >/dev/null 2>&1 || true) &
exec python3 mcp_server/server.py approvals-ui
