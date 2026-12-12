#!/usr/bin/env bash
set -euo pipefail

# MCP Core Universal Cloud Installer (Linux / VPS / Cloud VM / Container)
INSTALL_DIR="${MCP_INSTALL_DIR:-/opt/mcp-core}"
HOST_BIND="${DAEMON_HOST:-127.0.0.1}"
PORT="${DAEMON_PORT:-${MCP_PORT:-8765}}"
WORKSPACE_ROOT="${MCP_WORKSPACE_ROOT:-$(pwd)}"
BUILD_MODE="${MCP_BUILD_MODE:-cloud}"
CLOUD_TOKEN="${MCP_CLOUD_TOKEN:-$(python3 -c 'import secrets; print(secrets.token_hex(24))')}"

echo "[1/4] Preparing installation directory: $INSTALL_DIR"
mkdir -p "$INSTALL_DIR" "$INSTALL_DIR/data"
cp -r ./* "$INSTALL_DIR/"

echo "[2/4] Verifying Python 3 runtime"
if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 is required. Install python3 and re-run." >&2
  exit 1
fi

echo "[3/4] Running MCP Core self-check (mode=$BUILD_MODE)"
MCP_WORKSPACE_ROOT="$WORKSPACE_ROOT" MCP_DB_PATH="$INSTALL_DIR/data/mcp_system.db" \
  MCP_BUILD_MODE="$BUILD_MODE" MCP_ENABLE_LOCAL_EXEC=false \
  python3 "$INSTALL_DIR/server.py" --check

if command -v systemctl >/dev/null 2>&1 && [ "$(id -u)" -eq 0 ]; then
  echo "[4/4] Registering systemd service (mcp-core.service)"
  cat <<EOF >/etc/systemd/system/mcp-core.service
[Unit]
Description=MCP Core Universal Python Server ($BUILD_MODE)
After=network.target

[Service]
Type=simple
WorkingDirectory=$INSTALL_DIR
Environment=MCP_WORKSPACE_ROOT=$WORKSPACE_ROOT
Environment=MCP_DB_PATH=$INSTALL_DIR/data/mcp_system.db
Environment=MCP_BUILD_MODE=$BUILD_MODE
Environment=MCP_ENABLE_LOCAL_EXEC=false
Environment=DAEMON_HOST=$HOST_BIND
Environment=DAEMON_PORT=$PORT
Environment=MCP_CLOUD_TOKEN=$CLOUD_TOKEN
ExecStart=/usr/bin/python3 $INSTALL_DIR/server.py --transport http --host $HOST_BIND --port $PORT
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now mcp-core.service
  echo "MCP Core is active on http://$HOST_BIND:$PORT/mcp (Bearer token stored in systemd unit; never echoed)."
else
  echo "[4/4] Starting standalone HTTP/SSE MCP server on $HOST_BIND:$PORT"
  cat <<EOF > "$INSTALL_DIR/.cloud.env"
MCP_BUILD_MODE=$BUILD_MODE
MCP_ENABLE_LOCAL_EXEC=false
DAEMON_HOST=$HOST_BIND
DAEMON_PORT=$PORT
MCP_CLOUD_TOKEN=$CLOUD_TOKEN
EOF
  chmod 600 "$INSTALL_DIR/.cloud.env"
  MCP_WORKSPACE_ROOT="$WORKSPACE_ROOT" MCP_DB_PATH="$INSTALL_DIR/data/mcp_system.db" \
    MCP_BUILD_MODE="$BUILD_MODE" MCP_ENABLE_LOCAL_EXEC=false MCP_CLOUD_TOKEN="$CLOUD_TOKEN" \
    DAEMON_HOST="$HOST_BIND" DAEMON_PORT="$PORT" \
    nohup python3 "$INSTALL_DIR/server.py" --transport http --host "$HOST_BIND" --port "$PORT" \
    > "$INSTALL_DIR/mcp-core.log" 2>&1 &
  echo "MCP Core started in background (PID $!). Endpoint: http://$HOST_BIND:$PORT/mcp"
  echo "Bearer token stored with chmod 600 in $INSTALL_DIR/.cloud.env (never echoed)."
fi
