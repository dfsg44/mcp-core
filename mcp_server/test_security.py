#!/usr/bin/env python3
"""
Automated Security Test Suite for Python MCP Core:
1. Bearer token enforcement on /mcp and /sse (401 on unauthenticated/bad tokens).
2. Removal of terminal_execute and db_query from cloud/public builds.
3. Blocking dangerous commands (rm -rf, mkfs, dd) before subprocess.run.
4. Read-only default capabilities for new operator accounts & explicit approval workflow.
5. service_registry_update returning recordOnly=True.
"""

from __future__ import annotations
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
import sqlite3
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

import db_manager  # noqa: E402
import server as mcp_server  # noqa: E402
import system_bridge  # noqa: E402


class SecurityTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.orig_db_path = os.environ.get("MCP_DB_PATH")
        self.orig_mode = os.environ.get("MCP_BUILD_MODE")
        self.orig_exec = os.environ.get("MCP_ENABLE_LOCAL_EXEC")
        os.environ["MCP_DB_PATH"] = str(Path(self.tmp_dir.name) / "test_mcp.db")
        os.environ["MCP_BUILD_MODE"] = "cloud"
        os.environ["MCP_ENABLE_LOCAL_EXEC"] = "false"
        db_manager.init_db()

    def tearDown(self) -> None:
        for key, val in [
            ("MCP_DB_PATH", self.orig_db_path),
            ("MCP_BUILD_MODE", self.orig_mode),
            ("MCP_ENABLE_LOCAL_EXEC", self.orig_exec),
        ]:
            if val is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = val
        self.tmp_dir.cleanup()

    def test_db_connection_context_manager_closes_sqlite_handle(self) -> None:
        with db_manager.get_connection() as conn:
            row = conn.execute("SELECT 1 AS ok").fetchone()
            self.assertEqual(row["ok"], 1)
        with self.assertRaises(sqlite3.ProgrammingError):
            conn.execute("SELECT 1")

    def test_unauthenticated_mcp_and_sse_rejected_with_401_and_health_minimal(self) -> None:
        token = "test-cloud-token-abcdef123456"
        prev_token = "previous-cloud-token-654321"
        httpd = mcp_server.create_http_server(
            "127.0.0.1",
            0,
            expected_token=[token, prev_token],
            local_exec_allowed=False,
        )
        port = httpd.server_address[1]
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            # Minimal unauthenticated /health check
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=5) as health_resp:
                self.assertEqual(health_resp.status, 200)
                health = json.loads(health_resp.read().decode("utf-8"))
            self.assertEqual(health["status"], "ok")
            self.assertTrue(health["authRequired"])

            # Unauthenticated POST /mcp must return 401
            req_unauth = urllib.request.Request(
                f"http://127.0.0.1:{port}/mcp",
                data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req_unauth, timeout=5)
            self.assertEqual(ctx.exception.code, 401)
            ctx.exception.close()

            # Wrong Bearer token on GET /sse must return 401
            req_bad_sse = urllib.request.Request(
                f"http://127.0.0.1:{port}/sse",
                headers={"Authorization": "Bearer wrong-token"},
                method="GET",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx_sse:
                urllib.request.urlopen(req_bad_sse, timeout=5)
            self.assertEqual(ctx_sse.exception.code, 401)
            ctx_sse.exception.close()

            # Rotated previous Bearer token succeeds during rotation window
            req_prev = urllib.request.Request(
                f"http://127.0.0.1:{port}/mcp",
                data=json.dumps({"jsonrpc": "2.0", "id": 11, "method": "initialize"}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {prev_token}",
                },
                method="POST",
            )
            with urllib.request.urlopen(req_prev, timeout=5) as resp_prev:
                self.assertEqual(resp_prev.status, 200)

            # Valid Bearer token on POST /mcp returns 200 and omits shell/raw SQL tools
            req_auth = urllib.request.Request(
                f"http://127.0.0.1:{port}/mcp",
                data=json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {token}",
                },
                method="POST",
            )
            with urllib.request.urlopen(req_auth, timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                body = json.loads(resp.read().decode("utf-8"))
            tool_names = [t["name"] for t in body["result"]["tools"]]
            self.assertNotIn("terminal_execute", tool_names)
            self.assertNotIn("db_query", tool_names)
            self.assertNotIn("service_control", tool_names)
            self.assertIn("service_registry_update", tool_names)
            self.assertIn("db_preview_table", tool_names)

            # Oversized body (>256KB) returns 413
            oversized = json.dumps({"jsonrpc": "2.0", "id": 3, "method": "initialize", "params": {"pad": "x" * (270 * 1024)}}).encode("utf-8")
            req_big = urllib.request.Request(
                f"http://127.0.0.1:{port}/mcp",
                data=oversized,
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {token}",
                },
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx_big:
                urllib.request.urlopen(req_big, timeout=5)
            self.assertEqual(ctx_big.exception.code, 413)
            ctx_big.exception.close()
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_cloud_build_blocks_shell_and_raw_sql_execution(self) -> None:
        with self.assertRaises(PermissionError):
            mcp_server.call_tool("terminal_execute", {"command": "echo hi"}, local_exec_allowed=False)
        with self.assertRaises(PermissionError):
            mcp_server.call_tool("db_query", {"sql": "SELECT 1"}, local_exec_allowed=False)

    def test_public_build_exposes_read_only_tools_only(self) -> None:
        os.environ["MCP_BUILD_MODE"] = "public"
        tools = mcp_server.get_exposed_tools(local_exec_allowed=True, build_mode="public")
        tool_names = {t["name"] for t in tools}
        # Public read-only build must exclude M2-M5 and expose M1 read-only tools only
        for tool in tools:
            self.assertEqual(tool["annotations"]["module"], "m1")
            self.assertEqual(tool["annotations"]["riskLevel"], "read")
        self.assertIn("memory_get", tool_names)
        self.assertIn("task_list", tool_names)
        self.assertIn("daily_summary_radar", tool_names)
        for blocked in (
            "device_fs_list",
            "device_fs_write",
            "device_terminal_run",
            "service_registry_update",
            "browser_navigate",
            "youtube_draft_bundle",
            "desktop_click",
            "memory_set",
            "task_add",
            "fs_write_file",
            "fs_delete_path",
            "memory_remember",
            "account_open",
            "terminal_execute",
            "db_query",
        ):
            with self.assertRaises(PermissionError):
                mcp_server.call_tool(blocked, {"path": "x.txt", "content": "abc", "email": "a@b.com", "key": "k", "value": "v"}, build_mode="public")

    def test_tool_calls_write_redacted_audit_logs(self) -> None:
        secret_content = "SUPER_PRIVATE_TOKEN_VALUE_DO_NOT_LOG"
        mcp_server.call_tool("memory_remember", {"key": "api_note", "value": secret_content})
        logs = db_manager.run_sql("SELECT action, detail FROM audit_logs ORDER BY id DESC LIMIT 5")["rows"]
        self.assertTrue(any(row["action"] == "TOOL_CALL_OK" for row in logs))
        combined_details = "\n".join(row["detail"] for row in logs)
        self.assertNotIn(secret_content, combined_details)

    def test_dangerous_rm_rf_blocked_even_in_local_mode(self) -> None:
        os.environ["MCP_BUILD_MODE"] = "local"
        os.environ["MCP_ENABLE_LOCAL_EXEC"] = "true"
        with patch.object(subprocess, "run") as mock_run:
            for bad_cmd in ["rm -rf /", "rm -rf ./data", "rm -fr /tmp/x", "mkfs.ext4 /dev/sda", "dd if=/dev/zero of=/dev/sda"]:
                with self.assertRaises(PermissionError):
                    system_bridge.execute_terminal(bad_cmd)
            mock_run.assert_not_called()

    def test_new_account_defaults_read_only_until_explicit_approval(self) -> None:
        acc = db_manager.open_or_activate_account("Tester", "tester@example.com")
        self.assertEqual(acc["approvalStatus"], "read_only")
        self.assertEqual(acc["capabilities"], db_manager.READ_ONLY_CAPABILITIES)
        self.assertNotIn("files_write", acc["capabilities"])
        self.assertNotIn("terminal_exec", acc["capabilities"])

        approved = db_manager.approve_account_capabilities("tester@example.com", ["files_write", "services_admin"])
        self.assertEqual(approved["approvalStatus"], "approved")
        self.assertIn("files_write", approved["capabilities"])
        self.assertIn("services_admin", approved["capabilities"])

        revoked = db_manager.revoke_account_capabilities("tester@example.com")
        self.assertEqual(revoked["approvalStatus"], "read_only")
        self.assertEqual(revoked["capabilities"], db_manager.READ_ONLY_CAPABILITIES)

    def test_service_registry_update_marks_record_only(self) -> None:
        res = mcp_server.call_tool(
            "service_registry_update",
            {"serviceId": "cloud-sync-daemon", "action": "start"},
            local_exec_allowed=False,
        )
        self.assertTrue(res["recordOnly"])
        self.assertEqual(res["service"]["status"], "running")


if __name__ == "__main__":
    unittest.main(verbosity=2)
