#!/usr/bin/env python3
"""
MCP Core Server (Unified Modular Local-First Python MCP Server)
Supports:
  1. Standard JSON-RPC 2.0 over stdio
  2. Authenticated HTTP / JSON-RPC + SSE Gateway (--transport http)
  3. Self-diagnostic check (--check)

Domains (enabled via config flags in config.py):
  - M1 Core (JARKOS memory, tasks/missions, approvals queue, checkpoints, lessons, radar, legacy importer)
  - M2 Device (allowed-roots FS, process list, system metrics, non-shell allowlisted terminal)
  - M3 Browser (Playwright / playwright-cli automation with domain allowlist & approval gate)
  - M4 Content & Business (YouTube, freelance, digital products drafts + approval gate)
  - M5 Optional Desktop Control (xdotool/screenshot off by default)
"""

from __future__ import annotations
import argparse
import hashlib
import hmac
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from audit import SlidingRateLimiter
from config import load_config, resolve_build_mode
from db_manager import init_db, list_accounts
from registry import collect_tools, dispatch_tool, list_mcp_tools
from schemas import PolicyDeniedError, StructuredMcpError
from system_bridge import get_system_metrics, is_local_exec_enabled

SERVER_INFO = {
    "name": "mcp-core-python",
    "version": "2.0.0",
    "protocolVersion": "2025-03-26",
}

MAX_HTTP_BODY_BYTES = 256 * 1024


def _sha256_digest(value: str) -> bytes:
    return hashlib.sha256(value.encode("utf-8")).digest()


def verify_bearer_header(auth_header: str | None, expected_token: str | list[str] | None) -> bool:
    candidates: list[str] = []
    if isinstance(expected_token, list):
        candidates = [t.strip() for t in expected_token if t and t.strip()]
    elif expected_token and expected_token.strip():
        candidates = [expected_token.strip()]

    if not candidates or not auth_header:
        return False

    parts = auth_header.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return False
    provided = parts[1].strip()
    if not provided:
        return False

    provided_digest = _sha256_digest(provided)
    matched = False
    for candidate in candidates:
        if hmac.compare_digest(provided_digest, _sha256_digest(candidate)):
            matched = True
    return matched


def get_exposed_tools(local_exec_allowed: bool | None = None, build_mode: str | None = None) -> list[dict[str, Any]]:
    return list_mcp_tools(local_exec_allowed=local_exec_allowed, build_mode=build_mode)


def call_tool(
    name: str,
    args: dict[str, Any] | None = None,
    local_exec_allowed: bool | None = None,
    build_mode: str | None = None,
    actor: str = "mcp-client",
) -> Any:
    return dispatch_tool(
        name,
        args or {},
        local_exec_allowed=local_exec_allowed,
        build_mode=build_mode,
        actor=actor,
    )


def handle_jsonrpc(
    req: dict[str, Any],
    local_exec_allowed: bool | None = None,
    build_mode: str | None = None,
    actor: str = "mcp-client",
) -> dict[str, Any] | None:
    req_id = req.get("id")
    method = req.get("method", "")
    params = req.get("params") or {}
    cfg = load_config(build_mode_override=build_mode)

    if method == "notifications/initialized":
        return None

    try:
        if method == "initialize":
            result = {
                "protocolVersion": SERVER_INFO["protocolVersion"],
                "capabilities": {"tools": {}, "resources": {}},
                "serverInfo": {"name": SERVER_INFO["name"], "version": SERVER_INFO["version"]},
            }
        elif method == "tools/list":
            result = {"tools": get_exposed_tools(local_exec_allowed=local_exec_allowed, build_mode=cfg.build_mode)}
        elif method == "tools/call":
            tool_name = str(params.get("name", ""))
            tool_args = params.get("arguments") or {}
            output = call_tool(
                tool_name,
                tool_args,
                local_exec_allowed=local_exec_allowed,
                build_mode=cfg.build_mode,
                actor=actor,
            )
            result = {
                "content": [{"type": "text", "text": json.dumps(output, ensure_ascii=False, indent=2)}],
                "structuredContent": output if isinstance(output, dict) else {"result": output},
            }
        elif method == "resources/list":
            resources: list[dict[str, Any]] = []
            if cfg.build_mode != "public" and cfg.enable_m2:
                resources.append(
                    {
                        "uri": "mcp://system/metrics",
                        "name": "Live Computer Telemetry",
                        "mimeType": "application/json",
                    }
                )
            if cfg.build_mode != "public":
                resources.append(
                    {
                        "uri": "mcp://system/accounts",
                        "name": "Active Operator Accounts",
                        "mimeType": "application/json",
                    }
                )
            result = {"resources": resources}
        elif method == "resources/read":
            uri = str(params.get("uri", ""))
            if uri == "mcp://system/metrics":
                if cfg.build_mode == "public" or not cfg.enable_m2:
                    raise PolicyDeniedError("Device metrics resource is excluded in public/disabled M2 mode.")
                data: Any = get_system_metrics()
            elif uri == "mcp://system/accounts":
                if cfg.build_mode == "public":
                    raise PolicyDeniedError("Accounts resource is disabled in public read-only build.")
                data = list_accounts()
            else:
                raise StructuredMcpError("RESOURCE_NOT_FOUND", f"Unknown resource URI: {uri}", http_status=404, rpc_code=-32602)
            result = {
                "contents": [
                    {"uri": uri, "mimeType": "application/json", "text": json.dumps(data, ensure_ascii=False, indent=2)}
                ]
            }
        else:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": f"Method not found: {method}"},
            }

        return {"jsonrpc": "2.0", "id": req_id, "result": result}
    except StructuredMcpError as exc:
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {
                "code": exc.rpc_code,
                "message": exc.message,
                "data": exc.to_dict(),
            },
        }
    except Exception as exc:
        return {
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {"code": -32000, "message": str(exc)},
        }


def run_stdio() -> None:
    init_db()
    cfg = load_config()
    local_allowed = is_local_exec_enabled()
    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            req = json.loads(raw)
        except json.JSONDecodeError as exc:
            sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": str(exc)}}) + "\n")
            sys.stdout.flush()
            continue
        resp = handle_jsonrpc(req, local_exec_allowed=local_allowed, build_mode=cfg.build_mode, actor="stdio-client")
        if resp is not None:
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()


class CloudMCPHandler(BaseHTTPRequestHandler):
    expected_tokens: list[str] = []
    local_exec_allowed: bool = False
    build_mode: str | None = None
    rate_limiter: SlidingRateLimiter = SlidingRateLimiter(max_requests=90, window_seconds=60)

    def _send_json(self, status_code: int, payload: dict[str, Any], headers: dict[str, str] | None = None) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if headers:
            for k, v in headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _reject_unauthorized(self) -> None:
        self._send_json(
            401,
            {
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32001, "message": "Unauthorized: Bearer token required"},
            },
            headers={"WWW-Authenticate": 'Bearer realm="mcp-core-python"'},
        )

    def _expected_token_list(self) -> list[str]:
        if self.expected_tokens:
            return self.expected_tokens
        tokens = [os.environ.get("MCP_CLOUD_TOKEN", "").strip(), os.environ.get("MCP_CLOUD_TOKEN_PREVIOUS", "").strip()]
        return [t for t in tokens if t]

    def _actor_id(self) -> str:
        ip = self.client_address[0] if self.client_address else "unknown"
        auth = self.headers.get("Authorization") or "anon"
        tok_hash = hashlib.sha256(auth.encode("utf-8")).hexdigest()[:12]
        return f"{ip}:{tok_hash}"

    def _is_authorized(self) -> bool:
        return verify_bearer_header(self.headers.get("Authorization"), self._expected_token_list())

    def _check_rate_limit(self) -> bool:
        if not self.rate_limiter.allow(self._actor_id()):
            self._send_json(
                429,
                {
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": -32029, "message": "Too Many Requests"},
                },
                headers={"Retry-After": "60"},
            )
            return False
        return True

    def do_GET(self) -> None:
        if self.path == "/health":
            mode = self.build_mode or resolve_build_mode()
            self._send_json(
                200,
                {
                    "status": "ok",
                    "buildMode": mode,
                    "authRequired": True,
                },
            )
            return

        if not self._is_authorized():
            self._reject_unauthorized()
            return

        if not self._check_rate_limit():
            return

        if self.path == "/sse":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(b"event: endpoint\ndata: /mcp\n\n")
            self.wfile.flush()
            return

        self._send_json(404, {"ok": False, "error": "Not found"})

    def do_POST(self) -> None:
        if not self._is_authorized():
            self._reject_unauthorized()
            return

        if not self._check_rate_limit():
            return

        if self.path != "/mcp":
            self._send_json(404, {"ok": False, "error": "Not found"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Content-Length"}})
            return

        if length > MAX_HTTP_BODY_BYTES:
            self._send_json(
                413,
                {"jsonrpc": "2.0", "id": None, "error": {"code": -32000, "message": "Payload too large"}},
            )
            return

        raw = self.rfile.read(max(0, length)).decode("utf-8", errors="replace")
        try:
            req = json.loads(raw)
        except json.JSONDecodeError:
            self._send_json(
                400,
                {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Malformed JSON payload"}},
            )
            return

        resp = handle_jsonrpc(
            req,
            local_exec_allowed=self.local_exec_allowed,
            build_mode=self.build_mode,
            actor=self._actor_id(),
        ) or {
            "jsonrpc": "2.0",
            "id": req.get("id"),
            "result": {},
        }
        self._send_json(200, resp)

    def log_message(self, format: str, *args: Any) -> None:
        return


def create_http_server(
    host: str,
    port: int,
    expected_token: str | list[str],
    local_exec_allowed: bool = False,
    build_mode: str | None = None,
) -> ThreadingHTTPServer:
    init_db()
    tokens = expected_token if isinstance(expected_token, list) else [expected_token]
    cleaned_tokens = [t.strip() for t in tokens if t and t.strip()]

    class BoundHandler(CloudMCPHandler):
        pass

    BoundHandler.expected_tokens = cleaned_tokens
    BoundHandler.local_exec_allowed = local_exec_allowed
    BoundHandler.build_mode = build_mode
    BoundHandler.rate_limiter = SlidingRateLimiter(max_requests=90, window_seconds=60)
    return ThreadingHTTPServer((host, port), BoundHandler)


def run_http(host: str, port: int) -> None:
    tokens = [
        os.environ.get("MCP_CLOUD_TOKEN", "").strip(),
        os.environ.get("MCP_CLOUD_TOKEN_PREVIOUS", "").strip(),
    ]
    cleaned = [t for t in tokens if t]
    if not cleaned:
        raise RuntimeError("MCP_CLOUD_TOKEN environment variable is required to start HTTP/SSE transport.")
    cfg = load_config(host_override=host)
    server = create_http_server(
        host,
        port,
        expected_token=cleaned,
        local_exec_allowed=cfg.enable_local_exec,
        build_mode=cfg.build_mode,
    )
    print(
        f"MCP Core Python server listening on http://{host}:{port}/mcp (mode={cfg.build_mode}, m1={cfg.enable_m1}, m2={cfg.enable_m2}, m3={cfg.enable_m3}, m4={cfg.enable_m4}, m5={cfg.enable_m5_desktop})",
        file=sys.stderr,
    )
    server.serve_forever()


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] in ("approve", "reject", "pending", "approver-init", "approvals-ui"):
        import approver
        sys.exit(approver.cli(sys.argv[1:]))
    cfg = load_config()
    parser = argparse.ArgumentParser(description="MCP Core Unified Modular Python Server")
    parser.add_argument("--transport", choices=["stdio", "http"], default="stdio")
    parser.add_argument("--host", default=cfg.host)
    parser.add_argument("--port", type=int, default=cfg.port)
    parser.add_argument("--check", action="store_true", help="Run self-check and print server metadata")
    args = parser.parse_args()

    init_db()
    runtime_cfg = load_config(host_override=args.host)
    if args.check:
        tools = collect_tools(runtime_cfg)
        print(
            json.dumps(
                {
                    "ok": True,
                    "server": SERVER_INFO,
                    "buildMode": runtime_cfg.build_mode,
                    "modules": {
                        "m1_core": runtime_cfg.enable_m1,
                        "m2_device": runtime_cfg.enable_m2,
                        "m3_browser": runtime_cfg.enable_m3,
                        "m4_business": runtime_cfg.enable_m4,
                        "m5_desktop": runtime_cfg.enable_m5_desktop,
                        "terminal": runtime_cfg.enable_terminal,
                    },
                    "tools": [t.name for t in tools],
                    "metrics": get_system_metrics() if runtime_cfg.enable_m2 else None,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return

    if args.transport == "http":
        run_http(args.host, args.port)
    else:
        run_stdio()


if __name__ == "__main__":
    main()
