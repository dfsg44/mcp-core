#!/usr/bin/env python3
from __future__ import annotations
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import db_manager  # noqa: E402
import registry  # noqa: E402
import server as mcp_server  # noqa: E402
from schemas import ApprovalRequiredError, PolicyDeniedError  # noqa: E402


class M4BusinessTestSuite(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.orig_env = {k: os.environ.get(k) for k in ("MCP_DB_PATH", "MCP_BUILD_MODE", "MCP_WORKSPACE_ROOT", "MCP_ALLOWED_ROOTS", "MCP_ENABLE_M4")}
        os.environ["MCP_DB_PATH"] = str(Path(self.tmp_dir.name) / "m4.db")
        os.environ["MCP_BUILD_MODE"] = "local"
        os.environ["MCP_WORKSPACE_ROOT"] = self.tmp_dir.name
        os.environ["MCP_ALLOWED_ROOTS"] = self.tmp_dir.name
        os.environ["MCP_ENABLE_M4"] = "true"
        registry._TOOL_RATE_LIMITER._buckets.clear()
        db_manager.init_db()

    def tearDown(self) -> None:
        for k, v in self.orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp_dir.cleanup()

    def test_youtube_drafts_and_unapproved_publish_blocked(self) -> None:
        bundle = mcp_server.call_tool(
            "youtube_draft_bundle",
            {"topic": "Local Python MCP Server", "audience": "backend engineers", "keywords": ["mcp", "sqlite"]},
        )
        self.assertTrue(bundle["draftOnly"])
        self.assertEqual(len(bundle["bundle"]["titles"]), 3)

        staged = mcp_server.call_tool("youtube_prepare_upload_draft", {"title": "Deploy Local MCP"})
        self.assertTrue(staged["draftOnly"])
        self.assertFalse(staged["published"])
        approval_id = staged["approvalRequest"]["id"]
        draft_id = staged["draft"]["id"]

        # Unapproved publish MUST be blocked
        with self.assertRaises(PolicyDeniedError):
            mcp_server.call_tool(
                "business_execute_approved_action",
                {"draftId": draft_id, "actionType": "publish", "approvalId": approval_id},
            )

        # Explicitly approve -> dispatch stub unlocks once
        db_manager.decide_approval(approval_id, "approved", decided_by="test-human")
        approved_res = mcp_server.call_tool(
            "business_execute_approved_action",
            {"draftId": draft_id, "actionType": "publish", "approvalId": approval_id},
        )
        self.assertTrue(approved_res["approved"])
        self.assertTrue(approved_res["adapterStub"])

    def test_freelance_notes_and_proposal_apply_approval_gate(self) -> None:
        note = mcp_server.call_tool(
            "freelance_notes_save",
            {"title": "Python Automation Leads", "platform": "Upwork", "targetRateUsd": 75, "notes": "Focus on MCP + Playwright jobs"},
        )
        self.assertTrue(note["ok"])

        draft = mcp_server.call_tool(
            "freelance_proposal_draft",
            {"projectTitle": "Custom MCP Integration", "proposedRateUsd": 1200, "proposalText": "Here is my scoped architecture plan..."},
        )
        self.assertTrue(draft["draftOnly"])
        self.assertFalse(draft["applied"])

        # Attempting to apply directly MUST raise ApprovalRequiredError
        with self.assertRaises(ApprovalRequiredError) as apply_ctx:
            mcp_server.call_tool(
                "freelance_proposal_draft",
                {
                    "projectTitle": "Custom MCP Integration",
                    "proposalText": "Submitting proposal now",
                    "applyNow": True,
                },
            )
        self.assertEqual(apply_ctx.exception.details["status"], "pending")
        listed = mcp_server.call_tool("freelance_notes_list", {})
        self.assertEqual(len(listed["notes"]), 1)
        self.assertGreaterEqual(len(listed["proposals"]), 2)

    def test_digital_product_plan_and_pay_approval_gate_and_public_exclusion(self) -> None:
        plan = mcp_server.call_tool(
            "digital_product_plan",
            {"productName": "JARKOS Starter Kit", "targetAudience": "solo founders", "basePriceUsd": 39},
        )
        self.assertTrue(plan["draftOnly"])
        self.assertEqual(len(plan["plan"]["pricingTiers"]), 3)

        # Attempting a paid action without approval queues a pending approval and blocks
        with self.assertRaises(ApprovalRequiredError):
            mcp_server.call_tool(
                "business_execute_approved_action",
                {"draftId": plan["draft"]["id"], "actionType": "pay"},
            )

        with self.assertRaises(PolicyDeniedError):
            mcp_server.call_tool("digital_product_plan", {"productName": "X", "targetAudience": "Y"}, build_mode="public")


if __name__ == "__main__":
    unittest.main(verbosity=2)
