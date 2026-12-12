#!/usr/bin/env python3
from __future__ import annotations
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import approver  # noqa: E402
import db_manager  # noqa: E402
import registry  # noqa: E402
import server as mcp_server  # noqa: E402
from config import load_config  # noqa: E402
from modules import m2_device  # noqa: E402
from schemas import PolicyDeniedError  # noqa: E402

ENV_KEYS = ("MCP_DB_PATH", "MCP_BUILD_MODE", "MCP_WORKSPACE_ROOT", "MCP_ALLOWED_ROOTS", "MCP_ENABLE_TERMINAL",
            "MCP_COMMAND_ALLOWLIST", "MCP_APPROVER_TOKEN_SHA256", "MCP_TOOL_RATE_LIMIT", "MCP_ENABLE_M2")


class SecurityFixesTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.orig = {k: os.environ.get(k) for k in ENV_KEYS}
        os.environ["MCP_DB_PATH"] = str(Path(self.tmp.name) / "sec.db")
        os.environ["MCP_BUILD_MODE"] = "local"
        os.environ["MCP_WORKSPACE_ROOT"] = self.tmp.name
        os.environ["MCP_ALLOWED_ROOTS"] = self.tmp.name
        os.environ["MCP_ENABLE_M2"] = "true"
        os.environ["MCP_ENABLE_TERMINAL"] = "true"
        os.environ["MCP_COMMAND_ALLOWLIST"] = "ls,cat,python3,git,find,env,sh"
        os.environ["MCP_TOOL_RATE_LIMIT"] = "500"
        registry._TOOL_RATE_LIMITER._buckets.clear()
        db_manager.init_db()

    def tearDown(self) -> None:
        for k, v in self.orig.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp.cleanup()

    # --- approvals are human-only ---
    def test_models_cannot_approve_via_tools(self) -> None:
        for mode in ("public", "cloud", "local"):
            names = [t["name"] for t in registry.list_mcp_tools(build_mode=mode)]
            self.assertNotIn("approval_approve", names)
            self.assertNotIn("approval_reject", names)
        with self.assertRaises(PolicyDeniedError):
            mcp_server.call_tool("approval_approve", {"approvalId": "abcd"})

    def test_human_channel_requires_token(self) -> None:
        req = mcp_server.call_tool("approval_request", {"domain": "device", "action": "x", "summary": "s", "riskLevel": "write"})
        with self.assertRaises(PermissionError):
            approver.decide_as_human(req["id"], "approved", "whatever")  # no hash configured
        token = "correct-horse-battery-staple"
        os.environ["MCP_APPROVER_TOKEN_SHA256"] = approver._hash(token)
        with self.assertRaises(PermissionError):
            approver.decide_as_human(req["id"], "approved", "wrong")
        row = approver.decide_as_human(req["id"], "approved", token)
        self.assertEqual(row["status"], "approved")
        self.assertEqual(row["decided_by"], "human-cli")

    def test_approvals_are_single_use_and_not_redecidable(self) -> None:
        req = mcp_server.call_tool("approval_request", {"domain": "device", "action": "x", "summary": "s", "riskLevel": "write"})
        db_manager.decide_approval(req["id"], "rejected", decided_by="t")
        with self.assertRaises(PermissionError):
            db_manager.decide_approval(req["id"], "approved", decided_by="t")  # rejected cannot flip to approved
        req2 = mcp_server.call_tool("approval_request", {"domain": "device", "action": "x", "summary": "s", "riskLevel": "write"})
        with self.assertRaises(PermissionError):
            db_manager.verify_and_consume_approval(req2["id"], "device", "x")  # pending cannot be consumed
        db_manager.decide_approval(req2["id"], "approved", decided_by="t")
        db_manager.verify_and_consume_approval(req2["id"], "device", "x")
        with self.assertRaises(PermissionError):
            db_manager.verify_and_consume_approval(req2["id"], "device", "x")  # replay blocked

    # --- bootstrap tools ---
    def test_capabilities_check_and_session_start(self) -> None:
        caps = mcp_server.call_tool("capabilities_check", {})
        self.assertEqual(caps["buildMode"], "local")
        self.assertTrue(any(t["name"] == "capabilities_check" for t in caps["tools"]))
        start = mcp_server.call_tool("session_start", {})
        self.assertIn("capabilities", start)
        self.assertIn("pendingApprovals", start)
        self.assertTrue(start["protocol"])
        pub = [t["name"] for t in registry.list_mcp_tools(build_mode="public")]
        self.assertIn("capabilities_check", pub)
        self.assertIn("session_start", pub)

    # --- terminal argument policy ---
    def _run(self, cmd: str):
        return mcp_server.call_tool("device_terminal_run", {"command": cmd})

    def test_interpreter_and_git_escape_hatches_blocked(self) -> None:
        for cmd in ("python3 -c print(1)", "python3 -m http.server", "git -c core.pager=x log",
                    "git config --list", "git push origin main", "git -C / status"):
            with self.assertRaises(PolicyDeniedError, msg=cmd):
                self._run(cmd)

    def test_find_exec_and_dangerous_binaries_blocked(self) -> None:
        for cmd in ("find . -exec ls {}", "find . -delete", "env ls", "sh script.sh"):
            with self.assertRaises((PolicyDeniedError, Exception), msg=cmd):
                self._run(cmd)

    def test_paths_outside_roots_blocked(self) -> None:
        with self.assertRaises(PolicyDeniedError):
            self._run("cat /etc/passwd")
        with self.assertRaises(PolicyDeniedError):
            self._run("cat ../../etc/hostname")

    def test_allowed_commands_still_work(self) -> None:
        (Path(self.tmp.name) / "a.txt").write_text("hello", encoding="utf-8")
        out = self._run("cat a.txt")
        self.assertEqual(out["exitCode"], 0)
        self.assertIn("hello", out["stdout"])
        out = self._run("python3 --version")
        self.assertEqual(out["exitCode"], 0)

    def test_child_env_is_scrubbed(self) -> None:
        os.environ["MCP_CLOUD_TOKEN"] = "supersecret"
        os.environ["MCP_APPROVER_TOKEN_SHA256"] = "a" * 64
        try:
            env = m2_device._scrubbed_env()
        finally:
            os.environ.pop("MCP_CLOUD_TOKEN", None)
        self.assertNotIn("MCP_CLOUD_TOKEN", env)
        self.assertNotIn("MCP_APPROVER_TOKEN_SHA256", env)


if __name__ == "__main__":
    unittest.main()
