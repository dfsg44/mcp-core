"""
M3 Browser Module:
Playwright / playwright-cli browser automation (navigate, snapshot, click, type, screenshot, tabs)
with strict domain allowlist and mandatory approval gate before form submit, login, purchase, or publish.
"""

from __future__ import annotations
import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import db_manager
from config import ServerConfig
from modules.base import ToolSpec
from schemas import ApprovalRequiredError, PolicyDeniedError, SchemaValidationError, StructuredMcpError

_SENSITIVE_INTENTS = {"submit_form", "login", "purchase", "publish"}
_SENSITIVE_SELECTOR_RE = re.compile(
    r"(submit|login|log[-_ ]?in|sign[-_ ]?in|checkout|purchase|buy[-_ ]?now|pay[-_ ]?now|publish|confirm[-_ ]?order|type\s*=\s*['\"]?submit)",
    re.I,
)


def validate_browser_url(raw_url: str, allowed_domains: tuple[str, ...]) -> str:
    clean = raw_url.strip()
    parsed = urlparse(clean)
    if parsed.scheme.lower() not in ("http", "https"):
        raise PolicyDeniedError(
            f"Unsupported or dangerous URL scheme '{parsed.scheme or 'none'}'; only http/https are allowed.",
            code="DISALLOWED_URL_SCHEME",
        )
    hostname = (parsed.hostname or "").strip().lower()
    if not hostname:
        raise SchemaValidationError("URL must contain a valid hostname.", "url")

    allowed = False
    for domain in allowed_domains:
        d = domain.strip().lower()
        if not d:
            continue
        if hostname == d or hostname.endswith(f".{d}"):
            allowed = True
            break

    if not allowed:
        raise PolicyDeniedError(
            f"Domain '{hostname}' is not on the configured browser allowlist ({', '.join(allowed_domains)}).",
            code="DOMAIN_NOT_ALLOWLISTED",
            details={"hostname": hostname, "allowedDomains": list(allowed_domains)},
        )
    return clean


def _resolve_screenshot_path(filename: str, config: ServerConfig) -> Path:
    if "\x00" in filename:
        raise PolicyDeniedError("Null bytes disallowed in screenshot path.", code="INVALID_PATH")
    base_dir = (config.allowed_roots[0] / ".mcp_artifacts").resolve()
    base_dir.mkdir(parents=True, exist_ok=True)
    clean_name = Path(filename.strip()).name if filename.strip() else "browser-capture.png"
    if not clean_name.lower().endswith(".png"):
        clean_name = f"{clean_name}.png"
    target = (base_dir / clean_name).resolve()
    if base_dir not in target.parents:
        raise PolicyDeniedError("Screenshot path escapes artifacts directory.", code="PATH_OUTSIDE_ALLOWED_ROOTS")
    return target


def _run_playwright_cli(session_id: str, cli_args: list[str], config: ServerConfig) -> dict[str, Any]:
    binary = shutil.which("playwright-cli")
    if not binary:
        raise StructuredMcpError(
            "BROWSER_UNAVAILABLE",
            "Playwright driver/CLI is not available on PATH.",
            http_status=503,
            rpc_code=-32000,
        )
    argv = [binary, f"-s={session_id}", *cli_args]
    completed = subprocess.run(
        argv,
        shell=False,
        cwd=str(config.allowed_roots[0]),
        capture_output=True,
        text=True,
        timeout=30,
    )
    if completed.returncode != 0:
        raise StructuredMcpError(
            "BROWSER_ACTION_FAILED",
            completed.stderr.strip() or completed.stdout.strip() or "Browser command failed.",
            http_status=400,
            rpc_code=-32000,
        )
    return {
        "driver": "playwright-cli",
        "sessionId": session_id,
        "output": completed.stdout.strip()[:8000],
    }


def _require_sensitive_approval(
    action: str,
    summary: str,
    payload: dict[str, Any],
    approval_id: str,
) -> None:
    if not approval_id.strip():
        approval = db_manager.create_approval_request(
            domain="browser",
            action=action,
            summary=summary,
            payload=payload,
            risk_level="write",
        )
        raise ApprovalRequiredError(
            approval,
            f"Sensitive browser action ({action}) requires explicit operator approval ('{approval['id']}').",
        )
    consumed = db_manager.verify_and_consume_approval(
        approval_id.strip(),
        expected_domain="browser",
        expected_action=action,
    )
    approved_payload = json.loads(consumed["payload_json"])
    if approved_payload.get("selector") != payload.get("selector"):
        raise PolicyDeniedError("Approved browser selector does not match requested target.", code="APPROVAL_PAYLOAD_MISMATCH")


def _handle_navigate(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    url = validate_browser_url(args["url"], config.browser_domains)
    session_id = args.get("sessionId", "mcp-browser")
    res = _run_playwright_cli(session_id, ["open", "--browser=chromium", url], config)
    return {"ok": True, "url": url, **res}


def _handle_snapshot(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    session_id = args.get("sessionId", "mcp-browser")
    res = _run_playwright_cli(session_id, ["snapshot"], config)
    return {"ok": True, **res}


def _handle_click(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    selector = args["selector"].strip()
    intent = args.get("intent", "interact")
    approval_id = args.get("approvalId", "")
    is_sensitive = intent in _SENSITIVE_INTENTS or bool(_SENSITIVE_SELECTOR_RE.search(selector))
    if is_sensitive:
        _require_sensitive_approval(
            action="sensitive_click",
            summary=f"Browser sensitive click ({intent}) on '{selector[:80]}'",
            payload={"selector": selector, "intent": intent},
            approval_id=approval_id,
        )
    session_id = args.get("sessionId", "mcp-browser")
    res = _run_playwright_cli(session_id, ["click", selector], config)
    return {"ok": True, "selector": selector, "sensitiveApproved": is_sensitive, **res}


def _handle_type(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    selector = args["selector"].strip()
    text = args["text"]
    submit = bool(args.get("submit", False))
    approval_id = args.get("approvalId", "")
    if submit or _SENSITIVE_SELECTOR_RE.search(selector):
        _require_sensitive_approval(
            action="sensitive_type_submit" if submit else "sensitive_type",
            summary=f"Browser form input{' + submit' if submit else ''} on '{selector[:80]}'",
            payload={"selector": selector, "submit": submit},
            approval_id=approval_id,
        )
    session_id = args.get("sessionId", "mcp-browser")
    cli_args = ["fill", selector, text]
    if submit:
        cli_args.append("--submit")
    res = _run_playwright_cli(session_id, cli_args, config)
    return {"ok": True, "selector": selector, "submitted": submit, **res}


def _handle_screenshot(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    session_id = args.get("sessionId", "mcp-browser")
    out_path = _resolve_screenshot_path(args.get("filename", "browser-capture.png"), config)
    res = _run_playwright_cli(session_id, ["screenshot", f"--filename={out_path}"], config)
    return {"ok": True, "savedPath": str(out_path), **res}


def _handle_tabs(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    action = args["action"]
    session_id = args.get("sessionId", "mcp-browser")
    if action == "list":
        return {"ok": True, "action": "list", **_run_playwright_cli(session_id, ["list"], config)}
    if action == "new":
        raw_url = args.get("url", "").strip()
        if not raw_url:
            raise SchemaValidationError("Field 'url' is required when action='new'.", "url")
        safe_url = validate_browser_url(raw_url, config.browser_domains)
        return {"ok": True, "action": "new", "url": safe_url, **_run_playwright_cli(session_id, ["open", "--browser=chromium", safe_url], config)}
    if action == "switch":
        target_session = args.get("targetSessionId", "").strip() or session_id
        return {"ok": True, "action": "switch", "activeSessionId": target_session, **_run_playwright_cli(target_session, ["snapshot"], config)}
    if action == "close":
        return {"ok": True, "action": "close", **_run_playwright_cli(session_id, ["close"], config)}
    raise SchemaValidationError(f"Unsupported tabs action: {action}", "action")


def get_tools(config: ServerConfig) -> list[ToolSpec]:
    if not config.enable_m3 or config.build_mode == "public":
        return []

    return [
        ToolSpec(
            name="browser_navigate",
            description="Navigate a managed browser tab strictly to a URL matching the domain allowlist.",
            risk_level="read",
            module="m3",
            rate_limit_per_min=30,
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "url": {"type": "string", "minLength": 4, "maxLength": 2000},
                    "sessionId": {"type": "string", "default": "mcp-browser", "maxLength": 40, "pattern": r"^[a-zA-Z0-9_-]+$"},
                },
                "required": ["url"],
            },
            handler=_handle_navigate,
        ),
        ToolSpec(
            name="browser_snapshot",
            description="Capture an accessible DOM/text snapshot of the current allowlisted page.",
            risk_level="read",
            module="m3",
            rate_limit_per_min=40,
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "sessionId": {"type": "string", "default": "mcp-browser", "maxLength": 40, "pattern": r"^[a-zA-Z0-9_-]+$"},
                },
            },
            handler=_handle_snapshot,
        ),
        ToolSpec(
            name="browser_click",
            description="Click an element on an allowlisted page; requires approval before form submit, login, purchase, or publish.",
            risk_level="write",
            module="m3",
            rate_limit_per_min=30,
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "selector": {"type": "string", "minLength": 1, "maxLength": 300},
                    "intent": {
                        "type": "string",
                        "enum": ["interact", "submit_form", "login", "purchase", "publish"],
                        "default": "interact",
                    },
                    "approvalId": {"type": "string", "default": "", "maxLength": 40},
                    "sessionId": {"type": "string", "default": "mcp-browser", "maxLength": 40, "pattern": r"^[a-zA-Z0-9_-]+$"},
                },
                "required": ["selector"],
            },
            handler=_handle_click,
        ),
        ToolSpec(
            name="browser_type",
            description="Type text into an element on an allowlisted page (redacted logs; requires approval if submitting).",
            risk_level="write",
            module="m3",
            rate_limit_per_min=30,
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "selector": {"type": "string", "minLength": 1, "maxLength": 300},
                    "text": {"type": "string", "maxLength": 5000},
                    "submit": {"type": "boolean", "default": False},
                    "approvalId": {"type": "string", "default": "", "maxLength": 40},
                    "sessionId": {"type": "string", "default": "mcp-browser", "maxLength": 40, "pattern": r"^[a-zA-Z0-9_-]+$"},
                },
                "required": ["selector", "text"],
            },
            handler=_handle_type,
        ),
        ToolSpec(
            name="browser_screenshot",
            description="Capture a PNG screenshot into the workspace artifacts directory.",
            risk_level="read",
            module="m3",
            rate_limit_per_min=20,
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "filename": {"type": "string", "default": "browser-capture.png", "maxLength": 120},
                    "sessionId": {"type": "string", "default": "mcp-browser", "maxLength": 40, "pattern": r"^[a-zA-Z0-9_-]+$"},
                },
            },
            handler=_handle_screenshot,
        ),
        ToolSpec(
            name="browser_tabs",
            description="List, open (allowlisted URL), switch, or close managed browser tabs.",
            risk_level="read",
            module="m3",
            rate_limit_per_min=30,
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "action": {"type": "string", "enum": ["list", "new", "switch", "close"]},
                    "url": {"type": "string", "default": "", "maxLength": 2000},
                    "sessionId": {"type": "string", "default": "mcp-browser", "maxLength": 40, "pattern": r"^[a-zA-Z0-9_-]+$"},
                    "targetSessionId": {"type": "string", "default": "", "maxLength": 40},
                },
                "required": ["action"],
            },
            handler=_handle_tabs,
        ),
    ]
