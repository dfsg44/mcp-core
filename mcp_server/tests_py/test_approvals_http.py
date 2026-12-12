#!/usr/bin/env python3
from __future__ import annotations
import http.client
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import approvals_http  # noqa: E402
import approver  # noqa: E402
import db_manager  # noqa: E402

TOKEN = "t" * 64


class ApprovalsHttpTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.orig = {k: os.environ.get(k) for k in ("MCP_DB_PATH", approver.ENV_HASH)}
        os.environ["MCP_DB_PATH"] = str(Path(self.tmp.name) / "a.db")
        os.environ[approver.ENV_HASH] = approver._hash(TOKEN)
        db_manager.init_db()
        approvals_http._FAILS.clear()
        self.srv = approvals_http.make_server(0)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.port = self.srv.server_port

    def tearDown(self) -> None:
        self.srv.shutdown()
        self.srv.server_close()
        for k, v in self.orig.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp.cleanup()

    def req(self, method: str, path: str, headers: dict | None = None, body: dict | None = None, host: str | None = None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        h = {"Host": host or f"127.0.0.1:{self.port}", **(headers or {})}
        c.request(method, path, body=json.dumps(body) if body is not None else None, headers=h)
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, (json.loads(data) if data[:1] in (b"{", b"[") else data)

    def _new_approval(self) -> str:
        return db_manager.create_approval_request(domain="browser", action="sensitive_click", summary="s", payload={"x": 1}, risk_level="write")["id"]

    def _good(self) -> dict:
        return {"X-Approver-Token": TOKEN, "X-Requested-With": "approvals-ui", "Origin": f"http://127.0.0.1:{self.port}", "Content-Type": "application/json"}

    def test_requires_token_and_lists_pending(self) -> None:
        aid = self._new_approval()
        self.assertEqual(self.req("GET", "/api/pending")[0], 401)
        self.assertEqual(self.req("GET", "/api/pending", {"X-Approver-Token": "wrong"})[0], 401)
        code, rows = self.req("GET", "/api/pending", {"X-Approver-Token": TOKEN})
        self.assertEqual(code, 200)
        self.assertEqual([r["id"] for r in rows], [aid])

    def test_dns_rebinding_and_csrf_refused(self) -> None:
        self.assertEqual(self.req("GET", "/", host="evil.example.com")[0], 403)
        aid = self._new_approval()
        body = {"id": aid, "decision": "approved"}
        bad_origin = {**self._good(), "Origin": "http://evil.example.com"}
        self.assertEqual(self.req("POST", "/api/decide", bad_origin, body)[0], 403)
        no_xrw = {k: v for k, v in self._good().items() if k != "X-Requested-With"}
        self.assertEqual(self.req("POST", "/api/decide", no_xrw, body)[0], 403)
        self.assertEqual(db_manager.list_approvals(status="pending")[0]["id"], aid)

    def test_approve_once_and_replay_blocked(self) -> None:
        aid = self._new_approval()
        code, res = self.req("POST", "/api/decide", self._good(), {"id": aid, "decision": "approved"})
        self.assertEqual((code, res["status"]), (200, "approved"))
        code, _ = self.req("POST", "/api/decide", self._good(), {"id": aid, "decision": "rejected"})
        self.assertEqual(code, 409)

    def test_lockout_after_failed_attempts(self) -> None:
        for _ in range(5):
            self.assertEqual(self.req("GET", "/api/pending", {"X-Approver-Token": "bad"})[0], 401)
        self.assertEqual(self.req("GET", "/api/pending", {"X-Approver-Token": TOKEN})[0], 429)

    def test_refuses_to_start_without_tty(self) -> None:
        env = {**os.environ, approver.ENV_HASH: approver._hash(TOKEN)}
        r = subprocess.run([sys.executable, str(Path(__file__).resolve().parent.parent / "server.py"), "approvals-ui"],
                           stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=20, env=env)
        self.assertEqual(r.returncode, 3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
