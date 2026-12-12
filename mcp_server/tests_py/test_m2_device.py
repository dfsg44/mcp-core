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


class M2DeviceTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.root_a = Path(self.tmp_dir.name) / "root_a"
        self.root_b = Path(self.tmp_dir.name) / "root_b"
        self.outside = Path(self.tmp_dir.name) / "outside_secret"
        self.root_a.mkdir()
        self.root_b.mkdir()
        self.outside.mkdir()
        (self.outside / "secret.txt").write_text("top-secret", encoding="utf-8")

        self.orig_env = {
            k: os.environ.get(k)
            for k in (
                "MCP_DB_PATH",
                "MCP_BUILD_MODE",
                "MCP_WORKSPACE_ROOT",
                "MCP_ALLOWED_ROOTS",
                "MCP_ENABLE_M2",
                "MCP_ENABLE_TERMINAL",
                "MCP_COMMAND_ALLOWLIST",
            )
        }
        os.environ["MCP_DB_PATH"] = str(Path(self.tmp_dir.name) / "m2.db")
        os.environ["MCP_BUILD_MODE"] = "local"
        os.environ["MCP_WORKSPACE_ROOT"] = str(self.root_a)
        os.environ["MCP_ALLOWED_ROOTS"] = f"{self.root_a}{os.pathsep}{self.root_b}"
        os.environ["MCP_ENABLE_M2"] = "true"
        os.environ.pop("MCP_ENABLE_TERMINAL", None)  # ensure OFF by default
        os.environ["MCP_COMMAND_ALLOWLIST"] = "ls,pwd,echo"
        registry._TOOL_RATE_LIMITER._buckets.clear()
        db_manager.init_db()

    def tearDown(self) -> None:
        for k, v in self.orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp_dir.cleanup()

    def test_filesystem_multi_root_and_path_traversal_refused(self) -> None:
        written = mcp_server.call_tool("device_fs_write", {"path": "notes/todo.txt", "content": "hello m2"})
        self.assertTrue(written["saved"])

        read_back = mcp_server.call_tool("device_fs_read", {"path": "notes/todo.txt"})
        self.assertEqual(read_back["content"], "hello m2")

        moved = mcp_server.call_tool(
            "device_fs_move",
            {"sourcePath": "notes/todo.txt", "destinationPath": str(self.root_b / "moved.txt")},
        )
        self.assertTrue(moved["moved"])
        self.assertTrue((self.root_b / "moved.txt").is_file())

        # Path traversal and outside allowed roots MUST be refused
        for bad_path in ["../outside_secret/secret.txt", str(self.outside / "secret.txt"), "/etc/passwd"]:
            with self.assertRaises(PolicyDeniedError):
                mcp_server.call_tool("device_fs_read", {"path": bad_path})
            with self.assertRaises(PolicyDeniedError):
                mcp_server.call_tool("device_fs_write", {"path": bad_path, "content": "evil"})
            with self.assertRaises(PolicyDeniedError):
                mcp_server.call_tool("device_fs_delete", {"path": bad_path})

        # Deleting allowed root itself MUST be refused
        with self.assertRaises(PolicyDeniedError):
            mcp_server.call_tool("device_fs_delete", {"path": str(self.root_b)})

        deleted = mcp_server.call_tool("device_fs_delete", {"path": str(self.root_b / "moved.txt")})
        self.assertTrue(deleted["deleted"])

    def test_metrics_and_process_list(self) -> None:
        metrics = mcp_server.call_tool("device_system_metrics", {})
        self.assertIn("cpuCores", metrics)
        procs = mcp_server.call_tool("device_process_list", {"limit": 5})
        self.assertIsInstance(procs, list)

    def test_terminal_off_by_default_never_uses_shell_true_and_requires_approval_off_allowlist(self) -> None:
        # 1. OFF by default
        with self.assertRaises(PolicyDeniedError) as off_ctx:
            mcp_server.call_tool("device_terminal_run", {"command": "pwd"})
        self.assertEqual(off_ctx.exception.code, "TERMINAL_DISABLED_BY_DEFAULT")

        # 2. Enabled explicitly: allowlisted command runs with shell=False
        os.environ["MCP_ENABLE_TERMINAL"] = "true"
        with patch("modules.m2_device.subprocess.run") as mock_run:
            mock_run.return_value = subprocess.CompletedProcess(args=["pwd"], returncode=0, stdout="/tmp\n", stderr="")
            res = mcp_server.call_tool("device_terminal_run", {"command": "pwd"})
            self.assertFalse(res["shellUsed"])
            mock_run.assert_called_once()
            self.assertEqual(mock_run.call_args.kwargs["shell"], False)
            self.assertEqual(mock_run.call_args.args[0], ["pwd"])
            self.assertGreaterEqual(mock_run.call_args.kwargs["timeout"], 1)

        # 3. Shell operators are blocked cleanly
        with self.assertRaises(PolicyDeniedError):
            mcp_server.call_tool("device_terminal_run", {"command": "ls; whoami"})

        # 4. Dangerous commands blocked outright before any approval or execution
        with self.assertRaises(PolicyDeniedError):
            mcp_server.call_tool("device_terminal_run", {"command": "rm -rf /tmp/something"})

        # 5. Non-allowlisted command creates approval request and blocks until approved
        with patch("modules.m2_device.subprocess.run") as mock_run:
            with self.assertRaises(ApprovalRequiredError) as apr_ctx:
                mcp_server.call_tool("device_terminal_run", {"command": "uname -a"})
            mock_run.assert_not_called()
            approval_id = apr_ctx.exception.details["approvalId"]

        # Approving executes once with shell=False
        db_manager.decide_approval(approval_id, "approved", decided_by="test-human")
        with patch("modules.m2_device.subprocess.run") as mock_run:
            mock_run.return_value = subprocess.CompletedProcess(args=["uname", "-a"], returncode=0, stdout="Linux\n", stderr="")
            ok_res = mcp_server.call_tool("device_terminal_run", {"command": "uname -a", "approvalId": approval_id})
            self.assertEqual(ok_res["exitCode"], 0)
            self.assertEqual(mock_run.call_args.kwargs["shell"], False)


if __name__ == "__main__":
    unittest.main(verbosity=2)
