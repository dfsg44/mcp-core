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
from schemas import ApprovalRequiredError, PolicyDeniedError  # noqa: E402


class M3BrowserTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.orig_env = {
            k: os.environ.get(k)
            for k in (
                "MCP_DB_PATH",
                "MCP_BUILD_MODE",
                "MCP_WORKSPACE_ROOT",
                "MCP_ALLOWED_ROOTS",
                "MCP_ENABLE_M3",
                "MCP_BROWSER_ALLOWED_DOMAINS",
            )
        }
        os.environ["MCP_DB_PATH"] = str(Path(self.tmp_dir.name) / "m3.db")
        os.environ["MCP_BUILD_MODE"] = "local"
        os.environ["MCP_WORKSPACE_ROOT"] = self.tmp_dir.name
        os.environ["MCP_ALLOWED_ROOTS"] = self.tmp_dir.name
        os.environ["MCP_ENABLE_M3"] = "true"
        os.environ["MCP_BROWSER_ALLOWED_DOMAINS"] = "example.com,127.0.0.1"
        registry._TOOL_RATE_LIMITER._buckets.clear()
        db_manager.init_db()

    def tearDown(self) -> None:
        for k, v in self.orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp_dir.cleanup()

    def test_domain_allowlist_and_scheme_enforcement(self) -> None:
        with patch("modules.m3_browser.subprocess.run") as mock_run:
            # Disallowed domain and file:// / javascript: schemes must be blocked BEFORE calling playwright
            for bad_url in [
                "https://evil-phishing.example.org/login",
                "http://attacker.com",
                "file:///etc/passwd",
                "javascript:alert(1)",
            ]:
                with self.assertRaises(PolicyDeniedError):
                    mcp_server.call_tool("browser_navigate", {"url": bad_url})
                with self.assertRaises(PolicyDeniedError):
                    mcp_server.call_tool("browser_tabs", {"action": "new", "url": bad_url})
            mock_run.assert_not_called()

        with patch("modules.m3_browser.shutil.which", return_value="/usr/local/bin/playwright-cli"), patch(
            "modules.m3_browser.subprocess.run"
        ) as mock_run:
            mock_run.return_value = subprocess.CompletedProcess(args=[], returncode=0, stdout="Navigated", stderr="")
            res = mcp_server.call_tool("browser_navigate", {"url": "https://sub.example.com/docs"})
            self.assertTrue(res["ok"])
            self.assertEqual(mock_run.call_args.kwargs["shell"], False)

    def test_sensitive_click_and_submit_require_approval_gate(self) -> None:
        with patch("modules.m3_browser.shutil.which", return_value="/usr/local/bin/playwright-cli"), patch(
            "modules.m3_browser.subprocess.run"
        ) as mock_run:
            mock_run.return_value = subprocess.CompletedProcess(args=[], returncode=0, stdout="OK", stderr="")

            # Sensitive actions (login, purchase, publish, submit) must raise ApprovalRequiredError and NOT run
            for intent in ("submit_form", "login", "purchase", "publish"):
                with self.assertRaises(ApprovalRequiredError) as ctx:
                    mcp_server.call_tool("browser_click", {"selector": "#btn", "intent": intent})
                self.assertEqual(ctx.exception.details["status"], "pending")
            mock_run.assert_not_called()

            # Selector heuristics (button[type=submit]) + browser_type(submit=True) also block
            with self.assertRaises(ApprovalRequiredError) as type_ctx:
                mcp_server.call_tool("browser_type", {"selector": "#password", "text": "SuperSecret123", "submit": True})
            mock_run.assert_not_called()

            # Ensure typed password never leaked into audit logs
            logs = db_manager.run_sql("SELECT detail FROM audit_logs ORDER BY id DESC LIMIT 5")["rows"]
            self.assertTrue(all("SuperSecret123" not in r["detail"] for r in logs))

            # Explicit approval unblocks that exact action once
            approval_id = type_ctx.exception.details["approvalId"]
            db_manager.decide_approval(approval_id, "approved", decided_by="test-human")
            ok = mcp_server.call_tool(
                "browser_type",
                {"selector": "#password", "text": "SuperSecret123", "submit": True, "approvalId": approval_id},
            )
            self.assertTrue(ok["ok"])
            self.assertTrue(ok["submitted"])
            mock_run.assert_called_once()

    def test_screenshot_and_public_mode_exclusion(self) -> None:
        with patch("modules.m3_browser.shutil.which", return_value="/usr/local/bin/playwright-cli"), patch(
            "modules.m3_browser.subprocess.run"
        ) as mock_run:
            mock_run.return_value = subprocess.CompletedProcess(args=[], returncode=0, stdout="Saved", stderr="")
            shot = mcp_server.call_tool("browser_screenshot", {"filename": "../../outside.png"})
            self.assertTrue(shot["ok"])
            self.assertTrue(Path(shot["savedPath"]).parent.name == ".mcp_artifacts")

        # Excluded in public read-only build even if MCP_ENABLE_M3=true
        with self.assertRaises(PolicyDeniedError):
            mcp_server.call_tool("browser_navigate", {"url": "https://example.com"}, build_mode="public")


if __name__ == "__main__":
    unittest.main(verbosity=2)
