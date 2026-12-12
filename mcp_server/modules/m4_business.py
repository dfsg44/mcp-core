"""
M4 Content & Business Module:
- YouTube helper (script/title/description/SEO drafts + draft-only upload staging)
- Freelance helper (job search notes + per-project proposal drafts)
- Digital-products helper (analysis, pricing tiers, marketing plan drafts)
Strict rule: everything that sends, publishes, applies, or pays creates an
approval request and blocks until explicitly approved. Draft/stub stages are
labeled honestly without faking live third-party API submissions.
"""

from __future__ import annotations
import json
from typing import Any

import db_manager
from config import ServerConfig
from modules.base import ToolSpec
from modules.m2_device import _resolve_in_allowed_roots
from schemas import ApprovalRequiredError, PolicyDeniedError


def _handle_youtube_draft_bundle(args: dict[str, Any], _cfg: ServerConfig) -> dict[str, Any]:
    topic = args["topic"].strip()
    audience = args.get("audience", "developers").strip()
    keywords = [k.strip() for k in args.get("keywords", []) if k.strip()]
    hook = args.get("hook", "").strip() or f"Why {topic} matters now — practical breakdown."

    payload = {
        "draftOnly": True,
        "topic": topic,
        "audience": audience,
        "titles": [
            f"{topic}: Complete Practical Guide",
            f"How to Master {topic} Step by Step ({audience})",
            f"{topic} Explained Clearly (Zero Fluff)",
        ],
        "descriptionDraft": (
            f"{hook}\n\n"
            f"Target audience: {audience}\n"
            f"Key topics covered: {', '.join(keywords) if keywords else topic}\n"
        ),
        "seoTags": list(dict.fromkeys([topic.lower(), audience.lower(), *keywords])),
        "scriptOutline": args.get("scriptOutline", "") or (
            f"1. Hook: {hook}\n"
            f"2. Problem context for {audience}\n"
            f"3. Core walkthrough of {topic}\n"
            f"4. Key takeaways & next steps"
        ),
    }
    saved = db_manager.save_business_draft(
        domain="youtube_draft",
        title=payload["titles"][0],
        payload=payload,
        status="draft",
    )
    return {"ok": True, "draftOnly": True, "draft": saved, "bundle": payload}


def _handle_youtube_prepare_upload_draft(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    title = args["title"].strip()
    video_path = args.get("videoPath", "").strip()
    if video_path:
        resolved, _ = _resolve_in_allowed_roots(video_path, config, allow_root_itself=False)
        video_path = str(resolved)

    payload = {
        "draftOnly": True,
        "visibility": "private",
        "title": title,
        "description": args.get("description", ""),
        "tags": args.get("tags", []),
        "videoPath": video_path,
        "publishReadyStub": True,
    }
    approval = db_manager.create_approval_request(
        domain="business",
        action="publish",
        summary=f"YouTube upload/publish draft '{title}' (private draft staged; requires explicit approval)",
        payload={"title": title, "actionType": "publish"},
        risk_level="write",
    )
    saved = db_manager.save_business_draft(
        domain="youtube_upload_draft",
        title=title,
        payload=payload,
        status="approval_pending",
        approval_id=approval["id"],
    )
    return {
        "ok": True,
        "draftOnly": True,
        "published": False,
        "draft": saved,
        "approvalRequest": approval,
        "note": "Upload prepared as an offline DRAFT only and queued for explicit approval; nothing was uploaded or published.",
    }


def _handle_freelance_notes_save(args: dict[str, Any], _cfg: ServerConfig) -> dict[str, Any]:
    payload = {
        "platform": args.get("platform", "general"),
        "targetRateUsd": args.get("targetRateUsd", 0),
        "skills": args.get("skills", []),
        "notes": args["notes"].strip(),
    }
    saved = db_manager.save_business_draft(
        domain="freelance_note",
        title=args["title"].strip(),
        payload=payload,
        status="draft",
    )
    return {"ok": True, "noteRecord": saved}


def _handle_freelance_notes_list(args: dict[str, Any], _cfg: ServerConfig) -> dict[str, Any]:
    notes = db_manager.list_business_drafts(domain="freelance_note", limit=args.get("limit", 25))
    proposals = db_manager.list_business_drafts(domain="freelance_proposal", limit=args.get("limit", 25))
    return {"ok": True, "notes": notes, "proposals": proposals}


def _handle_freelance_proposal_draft(args: dict[str, Any], _cfg: ServerConfig) -> dict[str, Any]:
    project_title = args["projectTitle"].strip()
    send_or_apply = bool(args.get("applyNow", False))
    payload = {
        "draftOnly": not send_or_apply,
        "projectTitle": project_title,
        "clientName": args.get("clientName", "").strip(),
        "proposedRateUsd": args.get("proposedRateUsd", 0),
        "timeline": args.get("timeline", "2 weeks"),
        "proposalText": args["proposalText"].strip(),
    }

    if send_or_apply:
        approval = db_manager.create_approval_request(
            domain="business",
            action="apply",
            summary=f"Apply / submit freelance proposal for '{project_title}'",
            payload={"projectTitle": project_title, "actionType": "apply"},
            risk_level="write",
        )
        saved = db_manager.save_business_draft(
            domain="freelance_proposal",
            title=project_title,
            payload=payload,
            status="approval_pending",
            approval_id=approval["id"],
        )
        raise ApprovalRequiredError(
            approval,
            f"Submitting/applying a freelance proposal ('{saved['id']}') requires explicit approval ('{approval['id']}'). Draft saved offline.",
        )

    saved = db_manager.save_business_draft(
        domain="freelance_proposal",
        title=project_title,
        payload=payload,
        status="draft",
    )
    return {"ok": True, "draftOnly": True, "applied": False, "draft": saved}


def _handle_digital_product_plan(args: dict[str, Any], _cfg: ServerConfig) -> dict[str, Any]:
    name = args["productName"].strip()
    audience = args["targetAudience"].strip()
    base_price = float(args.get("basePriceUsd", 29))
    payload = {
        "draftOnly": True,
        "productName": name,
        "targetAudience": audience,
        "valueProposition": args.get("valueProposition", "").strip() or f"Focused toolkit helping {audience} save time.",
        "pricingTiers": [
            {"tier": "Starter", "priceUsd": round(base_price, 2), "includes": "Core digital asset"},
            {"tier": "Pro", "priceUsd": round(base_price * 2.0, 2), "includes": "Core asset + templates + guides"},
            {"tier": "Team", "priceUsd": round(base_price * 4.0, 2), "includes": "Multi-seat license + priority updates"},
        ],
        "marketingPlan": [
            f"1. Lead magnet teaser tailored for {audience}",
            "2. Pre-launch waitlist & feedback validation",
            "3. Launch week walkthrough content & social proof",
        ],
    }
    saved = db_manager.save_business_draft(
        domain="digital_product",
        title=name,
        payload=payload,
        status="draft",
    )
    return {"ok": True, "draftOnly": True, "draft": saved, "plan": payload}


def _handle_execute_approved_action(args: dict[str, Any], _cfg: ServerConfig) -> dict[str, Any]:
    draft_id = args["draftId"].strip()
    action_type = args["actionType"]
    approval_id = str(args.get("approvalId", "") or "").strip()

    draft = db_manager.get_business_draft(draft_id)
    if not draft:
        raise PolicyDeniedError(f"Business draft not found: {draft_id}", code="DRAFT_NOT_FOUND")

    if not approval_id:
        approval = db_manager.create_approval_request(
            domain="business",
            action=action_type,
            summary=f"Execute '{action_type}' for draft '{draft['title']}' ({draft_id})",
            payload={"draftId": draft_id, "actionType": action_type},
            risk_level="destructive",
        )
        db_manager.update_business_draft_status(draft_id, "approval_pending", approval["id"])
        raise ApprovalRequiredError(
            approval,
            f"Action '{action_type}' on '{draft_id}' is blocked until approval '{approval['id']}' is approved.",
        )

    consumed = db_manager.verify_and_consume_approval(
        approval_id,
        expected_domain="business",
        expected_action=action_type,
    )
    approved_payload = json.loads(consumed["payload_json"])
    if approved_payload.get("draftId") and approved_payload.get("draftId") != draft_id:
        raise PolicyDeniedError("Approved draftId does not match requested draftId.", code="APPROVAL_PAYLOAD_MISMATCH")

    updated = db_manager.update_business_draft_status(draft_id, "approved_ready_stub", approval_id)
    return {
        "ok": True,
        "approved": True,
        "adapterStub": True,
        "actionType": action_type,
        "draft": updated,
        "note": "Explicit approval verified & consumed. External API dispatch requires your external publisher/payment credentials.",
    }


def get_tools(config: ServerConfig) -> list[ToolSpec]:
    if not config.enable_m4 or config.build_mode == "public":
        return []

    return [
        ToolSpec(
            name="youtube_draft_bundle",
            description="Generate and save structured YouTube script, title, description, and SEO tag drafts in SQLite.",
            risk_level="write",
            module="m4",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "topic": {"type": "string", "minLength": 2, "maxLength": 200},
                    "audience": {"type": "string", "default": "developers", "maxLength": 120},
                    "keywords": {"type": "array", "items": {"type": "string"}, "default": [], "maxItems": 20},
                    "hook": {"type": "string", "default": "", "maxLength": 400},
                    "scriptOutline": {"type": "string", "default": "", "maxLength": 4000},
                },
                "required": ["topic"],
            },
            handler=_handle_youtube_draft_bundle,
        ),
        ToolSpec(
            name="youtube_prepare_upload_draft",
            description="Prepare an offline YouTube upload draft record and queue mandatory approval (never uploads unapproved).",
            risk_level="write",
            module="m4",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "title": {"type": "string", "minLength": 2, "maxLength": 150},
                    "description": {"type": "string", "default": "", "maxLength": 5000},
                    "tags": {"type": "array", "items": {"type": "string"}, "default": [], "maxItems": 30},
                    "videoPath": {"type": "string", "default": "", "maxLength": 400},
                },
                "required": ["title"],
            },
            handler=_handle_youtube_prepare_upload_draft,
        ),
        ToolSpec(
            name="freelance_notes_save",
            description="Save freelance job search notes, client criteria, and rate benchmarks into SQLite.",
            risk_level="write",
            module="m4",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "title": {"type": "string", "minLength": 2, "maxLength": 160},
                    "platform": {"type": "string", "default": "general", "maxLength": 60},
                    "targetRateUsd": {"type": "number", "default": 0, "minimum": 0, "maximum": 100000},
                    "skills": {"type": "array", "items": {"type": "string"}, "default": [], "maxItems": 20},
                    "notes": {"type": "string", "minLength": 1, "maxLength": 4000},
                },
                "required": ["title", "notes"],
            },
            handler=_handle_freelance_notes_save,
        ),
        ToolSpec(
            name="freelance_notes_list",
            description="List saved freelance job search notes and project proposal drafts.",
            risk_level="read",
            module="m4",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {"limit": {"type": "integer", "default": 25, "minimum": 1, "maximum": 100}},
            },
            handler=_handle_freelance_notes_list,
        ),
        ToolSpec(
            name="freelance_proposal_draft",
            description="Create a per-project freelance proposal draft; applying/sending creates a pending approval and blocks.",
            risk_level="write",
            module="m4",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "projectTitle": {"type": "string", "minLength": 2, "maxLength": 200},
                    "clientName": {"type": "string", "default": "", "maxLength": 120},
                    "proposedRateUsd": {"type": "number", "default": 0, "minimum": 0, "maximum": 1000000},
                    "timeline": {"type": "string", "default": "2 weeks", "maxLength": 80},
                    "proposalText": {"type": "string", "minLength": 5, "maxLength": 6000},
                    "applyNow": {"type": "boolean", "default": False},
                },
                "required": ["projectTitle", "proposalText"],
            },
            handler=_handle_freelance_proposal_draft,
        ),
        ToolSpec(
            name="digital_product_plan",
            description="Analyze market positioning, pricing tiers, and marketing plan drafts stored locally in SQLite.",
            risk_level="write",
            module="m4",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "productName": {"type": "string", "minLength": 2, "maxLength": 160},
                    "targetAudience": {"type": "string", "minLength": 2, "maxLength": 160},
                    "basePriceUsd": {"type": "number", "default": 29, "minimum": 1, "maximum": 50000},
                    "valueProposition": {"type": "string", "default": "", "maxLength": 500},
                },
                "required": ["productName", "targetAudience"],
            },
            handler=_handle_digital_product_plan,
        ),
        ToolSpec(
            name="business_execute_approved_action",
            description="Verify and consume an explicit operator approval before staging a publish, apply, send, or pay action.",
            risk_level="destructive",
            module="m4",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "draftId": {"type": "string", "minLength": 4, "maxLength": 40},
                    "actionType": {"type": "string", "enum": ["publish", "apply", "send", "pay"]},
                    "approvalId": {"type": "string", "default": "", "maxLength": 40},
                },
                "required": ["draftId", "actionType"],
            },
            handler=_handle_execute_approved_action,
        ),
    ]
