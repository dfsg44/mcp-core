#!/usr/bin/env python3
from __future__ import annotations
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import db_manager  # noqa: E402
import registry  # noqa: E402
import server as mcp_server  # noqa: E402
from schemas import PolicyDeniedError, RateLimitExceededError, SchemaValidationError  # noqa: E402


class M1CoreTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.orig_env = {k: os.environ.get(k) for k in ("MCP_DB_PATH", "MCP_BUILD_MODE", "MCP_WORKSPACE_ROOT", "MCP_ALLOWED_ROOTS", "MCP_TOOL_RATE_LIMIT")}
        os.environ["MCP_DB_PATH"] = str(Path(self.tmp_dir.name) / "m1.db")
        os.environ["MCP_BUILD_MODE"] = "cloud"
        os.environ["MCP_WORKSPACE_ROOT"] = self.tmp_dir.name
        os.environ["MCP_ALLOWED_ROOTS"] = self.tmp_dir.name
        os.environ["MCP_TOOL_RATE_LIMIT"] = "60"
        registry._TOOL_RATE_LIMITER._buckets.clear()
        db_manager.init_db()

    def tearDown(self) -> None:
        for k, v in self.orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp_dir.cleanup()

    def test_memory_crud_and_sqlite_connections_closed(self) -> None:
        saved = mcp_server.call_tool("memory_set", {"key": "proj.goal", "value": "local-first-mcp"})
        self.assertTrue(saved.get("saved"))
        recalled = mcp_server.call_tool("memory_get", {"keyPrefix": "proj."})
        self.assertEqual(len(recalled), 1)
        self.assertEqual(recalled[0]["memory_value"], "local-first-mcp")

        deleted = mcp_server.call_tool("memory_delete", {"key": "proj.goal"})
        self.assertEqual(deleted["deletedCount"], 1)
        self.assertEqual(mcp_server.call_tool("memory_get", {"keyPrefix": "proj."}), [])

        with db_manager.get_connection() as conn:
            conn.execute("SELECT 1").fetchone()
        with self.assertRaises(sqlite3.ProgrammingError):
            conn.execute("SELECT 1")

    def test_tasks_and_mission_planner_lifecycle(self) -> None:
        t1 = mcp_server.call_tool("task_add", {"title": "Implement M1", "project": "jarkos", "priority": "high"})
        self.assertEqual(t1["status"], "todo")

        mission = mcp_server.call_tool(
            "task_plan_mission",
            {"missionTitle": "Ship M1", "steps": ["Schema", "Tools", "Tests"], "project": "jarkos"},
        )
        self.assertEqual(len(mission["tasks"]), 3)

        completed = mcp_server.call_tool("task_complete", {"taskId": t1["id"], "outcomeNote": "Done cleanly"})
        self.assertEqual(completed["status"], "done")
        self.assertEqual(completed["outcome_note"], "Done cleanly")

        open_list = mcp_server.call_tool("task_list", {"status": "todo", "project": "jarkos"})
        self.assertEqual(len(open_list), 3)

    def test_approvals_checkpoints_lessons_and_radar(self) -> None:
        req = mcp_server.call_tool(
            "approval_request",
            {"domain": "browser", "action": "submit_form", "summary": "Submit invoice", "riskLevel": "write"},
        )
        self.assertEqual(req["status"], "pending")

        req2 = mcp_server.call_tool(
            "approval_request",
            {"domain": "device", "action": "terminal", "summary": "Run curl", "riskLevel": "destructive"},
        )
        approved = db_manager.decide_approval(req["id"], "approved", decided_by="test-human", note="Verified safe")
        self.assertEqual(approved["status"], "approved")

        rejected = db_manager.decide_approval(req2["id"], "rejected", decided_by="test-human", note="Too broad")
        self.assertEqual(rejected["status"], "rejected")

        pending_only = mcp_server.call_tool("approval_list", {"status": "pending"})
        self.assertEqual(len(pending_only), 0)

        chk = mcp_server.call_tool(
            "session_checkpoint_save",
            {"sessionId": "s1", "title": "M1 Done", "summary": "All M1 tables wired", "nextStep": "Start M2"},
        )
        self.assertEqual(chk["status"], "pending")
        got = mcp_server.call_tool("session_checkpoint_get", {"sessionId": "s1", "status": "pending"})
        self.assertEqual(len(got), 1)
        acked = mcp_server.call_tool("session_checkpoint_ack", {"checkpointId": chk["id"]})
        self.assertEqual(acked["status"], "acked")

        lesson = mcp_server.call_tool(
            "lesson_add",
            {"title": "Avoid shell=True", "lesson": "Always pass argv arrays to subprocess.run.", "category": "security"},
        )
        self.assertEqual(lesson["category"], "security")
        self.assertGreaterEqual(len(mcp_server.call_tool("lesson_list", {})), 1)

        radar = mcp_server.call_tool("daily_summary_radar", {})
        self.assertIn("counts", radar)
        self.assertIn("recentLessons", radar)

    def test_legacy_json_and_markdown_importers_and_traversal_block(self) -> None:
        export_file = Path(self.tmp_dir.name) / "jarkos_export.json"
        export_file.write_text(
            json.dumps(
                {
                    "memories": {"stack": "Python + SQLite"},
                    "tasks": [{"title": "Migrate legacy notes", "status": "todo"}],
                    "lessons": [{"title": "Import check", "lesson": "Validate before insert"}],
                    "checkpoints": [{"title": "Legacy checkpoint", "summary": "Exported", "nextStep": "Verify"}],
                }
            ),
            encoding="utf-8",
        )
        res_json = mcp_server.call_tool("import_legacy_exports", {"format": "json", "filePath": "jarkos_export.json"})
        self.assertEqual(res_json["importedCounts"], {"memories": 1, "tasks": 1, "lessons": 1, "checkpoints": 1})

        md_payload = """
- [ ] Unfinished imported task
- [x] Finished imported task
- Lesson: Always test auth | Verify 401 before releasing
- editor_preference: neovim
"""
        res_md = mcp_server.call_tool("import_legacy_exports", {"format": "markdown", "rawContent": md_payload})
        self.assertEqual(res_md["importedCounts"], {"memories": 1, "tasks": 2, "lessons": 1, "checkpoints": 0})

        with self.assertRaises(PolicyDeniedError):
            mcp_server.call_tool("import_legacy_exports", {"format": "json", "filePath": "../../etc/passwd"})

    def test_schema_validation_rate_limit_audit_redaction_and_public_mode(self) -> None:
        with self.assertRaises(SchemaValidationError):
            mcp_server.call_tool("task_add", {"title": ""})

        secret_val = "SECRET_TOKEN_XYZ_DO_NOT_LEAK"
        mcp_server.call_tool("memory_set", {"key": "api_secret", "value": secret_val})
        logs = db_manager.run_sql("SELECT detail FROM audit_logs ORDER BY id DESC LIMIT 5")["rows"]
        self.assertTrue(all(secret_val not in r["detail"] for r in logs))

        os.environ["MCP_TOOL_RATE_LIMIT"] = "2"
        registry._TOOL_RATE_LIMITER._buckets.clear()
        mcp_server.call_tool("task_list", {}, actor="rate-tester")
        mcp_server.call_tool("task_list", {}, actor="rate-tester")
        with self.assertRaises(RateLimitExceededError):
            mcp_server.call_tool("task_list", {}, actor="rate-tester")

        os.environ["MCP_BUILD_MODE"] = "public"
        public_tools = mcp_server.get_exposed_tools(build_mode="public")
        public_names = {t["name"] for t in public_tools}
        self.assertIn("memory_get", public_names)
        self.assertIn("daily_summary_radar", public_names)
        self.assertNotIn("memory_set", public_names)
        self.assertNotIn("task_add", public_names)
        with self.assertRaises(PolicyDeniedError):
            mcp_server.call_tool("task_add", {"title": "Blocked in public"}, build_mode="public")


if __name__ == "__main__":
    unittest.main(verbosity=2)
