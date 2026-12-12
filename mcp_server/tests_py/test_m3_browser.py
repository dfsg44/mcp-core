#!/usr/bin/env python3
"""End-to-end tests for the M3 browser engine: real headless Chrome against a local test server."""
from __future__ import annotations
import http.server
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import db_manager  # noqa: E402
import registry  # noqa: E402
import server as mcp_server  # noqa: E402
from modules.m3_engine import get_engine  # noqa: E402
from schemas import ApprovalRequiredError, PolicyDeniedError  # noqa: E402

PAGE = b"""<!doctype html><html><head></head><body>
<h1>Test</h1><img src="/missing.png">
<input id="name" placeholder="Your name">
<button id="hello" onclick="document.getElementById('out').textContent='hi '+document.getElementById('name').value">Greet</button>
<div id="out"></div><a href="#">dead</a>
<form onsubmit="return false"><input type="password" name="pw" placeholder="Password"><button type="submit">Go</button></form>
<input name="shipping_address" placeholder="Shipping address">
<button id="del" onclick="document.getElementById('out').textContent='deleted'">Delete account</button>
<script>console.error("boom")</script></body></html>"""


class _Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/redir":
            self.send_response(302)
            self.send_header("Location", f"http://localhost:{self.server.server_port}/")
            self.end_headers()
            return
        if self.path == "/missing.png":
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *args: object) -> None:
        pass


class M3BrowserE2E(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = tempfile.TemporaryDirectory()
        cls.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.srv.server_port}"
        cls.keys = ("MCP_DB_PATH", "MCP_BUILD_MODE", "MCP_WORKSPACE_ROOT", "MCP_ALLOWED_ROOTS", "MCP_ENABLE_M3",
                    "MCP_BROWSER_ALLOWED_DOMAINS", "MCP_BROWSER_PROFILE_DIR", "MCP_BROWSER_HEADLESS")
        cls.orig = {k: os.environ.get(k) for k in cls.keys}
        os.environ.update({
            "MCP_DB_PATH": str(Path(cls.tmp.name) / "m3.db"), "MCP_BUILD_MODE": "local",
            "MCP_WORKSPACE_ROOT": cls.tmp.name, "MCP_ALLOWED_ROOTS": cls.tmp.name, "MCP_ENABLE_M3": "true",
            "MCP_BROWSER_ALLOWED_DOMAINS": "127.0.0.1", "MCP_BROWSER_PROFILE_DIR": str(Path(cls.tmp.name) / "profile"),
            "MCP_BROWSER_HEADLESS": "true",
        })
        registry._TOOL_RATE_LIMITER._buckets.clear()
        db_manager.init_db()

    @classmethod
    def tearDownClass(cls) -> None:
        get_engine().close()
        cls.srv.shutdown()
        for k, v in cls.orig.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        cls.tmp.cleanup()

    def call(self, name: str, args: dict) -> dict:
        registry._TOOL_RATE_LIMITER._buckets.clear()
        return mcp_server.call_tool(name, args)

    def test_1_allowlist_scheme_and_redirect(self) -> None:
        for bad in ("http://attacker.com", "file:///etc/passwd", "javascript:alert(1)", "http://169.254.169.254/x"):
            with self.assertRaises(PolicyDeniedError):
                self.call("browser_navigate", {"url": bad})
        with self.assertRaises(PolicyDeniedError):
            self.call("browser_navigate", {"url": f"{self.base}/redir"})

    def test_2_snapshot_type_click_and_steps(self) -> None:
        nav = self.call("browser_navigate", {"url": self.base + "/"})
        self.assertEqual(nav["status"], 200)
        snap = self.call("browser_snapshot", {})
        self.assertGreater(snap["elementCount"], 3)
        res = self.call("browser_run_steps", {"steps": [
            {"action": "type", "placeholder": "Your name", "text": "Ana"},
            {"action": "click", "text": "Greet"},
            {"action": "extract", "selector": "#out"},
        ]})
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["results"][-1]["text"].strip(), "hi Ana")

    def test_3_secret_fields_blocked_but_pin_like_names_allowed(self) -> None:
        self.call("browser_navigate", {"url": self.base + "/"})
        with self.assertRaises(PolicyDeniedError):
            self.call("browser_type", {"placeholder": "Password", "text": "SuperSecret123"})
        ok = self.call("browser_type", {"placeholder": "Shipping address", "text": "1 Main St"})
        self.assertTrue(ok["ok"])
        logs = db_manager.run_sql("SELECT detail FROM audit_logs ORDER BY id DESC LIMIT 20")["rows"]
        self.assertTrue(all("SuperSecret123" not in r["detail"] for r in logs))

    def test_4_destructive_click_needs_approval_once(self) -> None:
        self.call("browser_navigate", {"url": self.base + "/"})
        with self.assertRaises(ApprovalRequiredError) as ctx:
            self.call("browser_click", {"text": "Delete account"})
        aid = ctx.exception.details["approvalId"]
        self.assertNotEqual(self.call("browser_extract", {"selector": "#out"})["text"].strip(), "deleted")
        db_manager.decide_approval(aid, "approved", decided_by="test-human")
        done = self.call("browser_click", {"text": "Delete account", "approvalId": aid})
        self.assertTrue(done["sensitiveApproved"])
        self.assertEqual(self.call("browser_extract", {"selector": "#out"})["text"].strip(), "deleted")
        with self.assertRaises(Exception):
            self.call("browser_click", {"text": "Delete account", "approvalId": aid})

    def test_5_diagnose_finds_runtime_and_page_gaps(self) -> None:
        self.call("browser_navigate", {"url": self.base + "/"})
        diag = self.call("browser_diagnose", {})
        kinds = {f["kind"] for f in diag["findings"]}
        self.assertTrue({"console-error", "http-error", "missing-title", "dead-links"} <= kinds, kinds)

    def test_6_screenshot_confined_and_public_mode_excluded(self) -> None:
        self.call("browser_navigate", {"url": self.base + "/"})
        shot = self.call("browser_screenshot", {"filename": "../../outside.png"})
        self.assertEqual(Path(shot["savedPath"]).parent.name, ".mcp_artifacts")
        with self.assertRaises(PolicyDeniedError):
            mcp_server.call_tool("browser_navigate", {"url": self.base}, build_mode="public")


if __name__ == "__main__":
    unittest.main(verbosity=2)
