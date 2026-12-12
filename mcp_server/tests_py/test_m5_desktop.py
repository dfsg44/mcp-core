#!/usr/bin/env python3
from __future__ import annotations
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import db_manager  # noqa: E402
import registry  # noqa: E402
import server as mcp_server  # noqa: E402
from schemas import PolicyDeniedError, StructuredMcpError  # noqa: E402


class M5DesktopTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.orig_env = {k: os.environ.get(k) for k in ("MCP_DB_PATH", "MCP_BUILD_MODE", "MCP_WORKSPACE_ROOT", "MCP_ALLOWED_ROOTS", "MCP_ENABLE_M5_DESKTOP")}
        os.environ["MCP_DB_PATH"] = str(Path(self.tmp_dir.name) / "m5.db")
        os.environ["MCP_BUILD_MODE"] = "local"
        os.environ["MCP_WORKSPACE_ROOT"] = self.tmp_dir.name
        os.environ["MCP_ALLOWED_ROOTS"] = self.tmp_dir.name
        os.environ.pop("MCP_ENABLE_M5_DESKTOP", None)  # ensure OFF by default
        registry._TOOL_RATE_LIMITER._buckets.clear()
        db_manager.init_db()

    def tearDown(self) -> None:
        for k, v in self.orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp_dir.cleanup()

    def test_m5_off_by_default_and_excluded_in_cloud_and_public(self) -> None:
        # OFF by default even in local mode
        tool_names = {t["name"] for t in mcp_server.get_exposed_tools(build_mode="local")}
        self.assertNotIn("desktop_click", tool_names)
        self.assertNotIn("desktop_type", tool_names)
        self.assertNotIn("desktop_screenshot", tool_names)
        with self.assertRaises(PolicyDeniedError):
            mcp_server.call_tool("desktop_click", {"x": 10, "y": 20}, build_mode="local")

        # Excluded in cloud and public even if flag is set true
        os.environ["MCP_ENABLE_M5_DESKTOP"] = "true"
        for mode in ("cloud", "public"):
            names = {t["name"] for t in mcp_server.get_exposed_tools(build_mode=mode)}
            self.assertNotIn("desktop_click", names)
            with self.assertRaises(PolicyDeniedError):
                mcp_server.call_tool("desktop_click", {"x": 10, "y": 20}, build_mode=mode)

    def test_m5_enabled_local_uses_xdotool_shell_false_and_redacts_typed_text(self) -> None:
        os.environ["MCP_ENABLE_M5_DESKTOP"] = "true"

        with patch("modules.m5_desktop.shutil.which", return_value=None):
            with self.assertRaises(StructuredMcpError) as unavail:
                mcp_server.call_tool("desktop_click", {"x": 100, "y": 200}, build_mode="local")
            self.assertEqual(unavail.exception.code, "DESKTOP_TOOL_UNAVAILABLE")

        with patch("modules.m5_desktop.shutil.which", return_value="/usr/bin/xdotool"), patch(
            "modules.m5_desktop.subprocess.run"
        ) as mock_run:
            mock_run.return_value = subprocess.CompletedProcess(args=[], returncode=0, stdout="", stderr="")
            click_res = mcp_server.call_tool("desktop_click", {"x": 150, "y": 250, "button": "left"}, build_mode="local")
            self.assertTrue(click_res["ok"])
            self.assertFalse(click_res["shellUsed"])
            self.assertEqual(mock_run.call_args.kwargs["shell"], False)
            self.assertEqual(mock_run.call_args.args[0], ["/usr/bin/xdotool", "mousemove", "--sync", "150", "250", "click", "1"])

            secret_typed = "MY_DESKTOP_SECRET_PASSWORD"
            type_res = mcp_server.call_tool("desktop_type", {"text": secret_typed}, build_mode="local")
            self.assertEqual(type_res["typedChars"], len(secret_typed))
            self.assertEqual(mock_run.call_args.kwargs["shell"], False)
            logs = db_manager.run_sql("SELECT detail FROM audit_logs ORDER BY id DESC LIMIT 5")["rows"]
            self.assertTrue(all(secret_typed not in r["detail"] for r in logs))


if __name__ == "__main__":
    unittest.main(verbosity=2)
