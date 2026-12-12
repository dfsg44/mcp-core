"""
M3 Browser Module — fast, resilient browser automation on one persistent, isolated Chrome profile.

Fluid by default, gated only where it matters:
- Navigation, snapshot, reading, scrolling, typing into ordinary fields, clicking: instant, no approval.
- Auto-wait, auto-scroll, click fallbacks (normal -> force -> JS), stale-ref self-healing, batch steps.
- Needs a human-approved approvalId: payments/purchases, deletes, publish/send, and submitting forms that
  contain password/card fields (or an explicit sensitive intent).
- Never typed by the model: password and card fields (log in once in the browser window; the profile keeps the session).
- Domain allowlist: direct navigations are aborted at the network layer; redirect hops (not routed by Playwright)
  and link-driven navigations are caught by a post-action guard that resets the page to about:blank. "*" is honoured in local mode only.
"""

from __future__ import annotations
import ipaddress
import os
import re
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import db_manager
from config import ServerConfig
from modules.base import ToolSpec
from modules.m3_engine import (
    DIAGNOSE_JS,
    ELEMENT_INFO_JS,
    SNAPSHOT_JS,
    BrowserUnavailable,
    get_engine,
)
from schemas import ApprovalRequiredError, PolicyDeniedError, SchemaValidationError, StructuredMcpError

_SENSITIVE_INTENTS = {"submit_form", "login", "purchase", "publish"}
_FIN_RE = re.compile(r"\b(pay|buy|purchase|checkout|place\s*order|confirm\s*order|donate|transfer|withdraw|subscribe)\b", re.I)
_DESTR_RE = re.compile(r"\b(delete|destroy|deactivate|close\s*account|cancel\s*subscription)\b", re.I)
_PUB_RE = re.compile(r"\b(publish|post|send|tweet|submit\s*order)\b", re.I)
_CARD_FIELD_RE = re.compile(r"(?<![a-z])(card\w*|cvv|cvc|iban|ssn|passw\w*|otp|2fa|pin)(?![a-z])", re.I)
_REF_RE = re.compile(r"^e[0-9]{1,4}$")
_KEY_RE = re.compile(r"^[A-Za-z0-9+_ -]{1,40}$")
_BLOCKED_HOSTS = ("metadata.google.internal", "metadata")


# ---------------------------------------------------------------- URL policy
def _host_allowed(hostname: str, allowed_domains: tuple[str, ...], build_mode: str) -> bool:
    for domain in allowed_domains:
        d = domain.strip().lower()
        if not d:
            continue
        if d == "*" and build_mode == "local":
            return True
        if hostname == d or hostname.endswith(f".{d}"):
            return True
    return False


def _is_metadata_target(hostname: str) -> bool:
    if hostname in _BLOCKED_HOSTS:
        return True
    try:
        return ipaddress.ip_address(hostname).is_link_local
    except ValueError:
        return False


def validate_browser_url(raw_url: str, allowed_domains: tuple[str, ...], build_mode: str = "cloud") -> str:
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
    if _is_metadata_target(hostname):
        raise PolicyDeniedError("Link-local / cloud-metadata addresses are blocked.", code="DOMAIN_NOT_ALLOWLISTED")
    if not _host_allowed(hostname, allowed_domains, build_mode):
        raise PolicyDeniedError(
            f"Domain '{hostname}' is not on the configured browser allowlist ({', '.join(allowed_domains)}).",
            code="DOMAIN_NOT_ALLOWLISTED",
            details={"hostname": hostname, "allowedDomains": list(allowed_domains)},
        )
    return clean


def _url_ok(url: str, config: ServerConfig) -> bool:
    try:
        validate_browser_url(url, config.browser_domains, config.build_mode)
        return True
    except Exception:  # noqa: BLE001
        return False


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


# ---------------------------------------------------------------- engine access
def _headless() -> bool:
    return os.environ.get("MCP_BROWSER_HEADLESS", "true").strip().lower() not in ("0", "false", "no")


def _profile_dir() -> str:
    d = os.environ.get("MCP_BROWSER_PROFILE_DIR") or str(Path.home() / ".mcp_browser_profile")
    Path(d).mkdir(parents=True, exist_ok=True)
    return d


def _exec(config: ServerConfig, fn: Any) -> Any:
    eng = get_engine()

    def job() -> Any:
        eng.ensure(lambda u: _url_ok(u, config), _headless(), _profile_dir())
        return fn(eng, eng.current())

    try:
        return eng.run(job)
    except BrowserUnavailable as exc:
        raise StructuredMcpError("BROWSER_UNAVAILABLE", str(exc), http_status=503, rpc_code=-32000) from exc
    except StructuredMcpError:
        raise
    except Exception as exc:  # noqa: BLE001
        code = "BROWSER_TIMEOUT" if type(exc).__name__ == "TimeoutError" else "BROWSER_ACTION_FAILED"
        raise StructuredMcpError(code, str(exc).splitlines()[0][:300], http_status=400, rpc_code=-32000) from exc


# ---------------------------------------------------------------- approvals
def _require_approval(action: str, summary: str, payload: dict[str, Any], approval_id: str) -> None:
    if not approval_id.strip():
        approval = db_manager.create_approval_request(
            domain="browser", action=action, summary=summary, payload=payload, risk_level="write"
        )
        raise ApprovalRequiredError(
            approval,
            f"Sensitive browser action ({action}) needs a human approval: run `server.py approve {approval['id']}` then retry with approvalId.",
        )
    consumed = db_manager.verify_and_consume_approval(approval_id.strip(), expected_domain="browser", expected_action=action)
    import json

    approved = json.loads(consumed["payload_json"])
    if approved.get("element") != payload.get("element") or approved.get("host") != payload.get("host"):
        raise PolicyDeniedError("Approved browser target does not match the requested element.", code="APPROVAL_PAYLOAD_MISMATCH")


def _host(page: Any) -> str:
    return (urlparse(page.url).hostname or "").lower()


def _page_url_permitted(url: str, config: ServerConfig) -> bool:
    if not url or url == "about:blank" or url.startswith("chrome-error:"):
        return True
    return urlparse(url).scheme.lower() in ("http", "https") and _url_ok(url, config)


def _guard(page: Any, config: ServerConfig) -> None:
    """Playwright does not route redirect hops, so verify where the page really is. Off-allowlist -> blank it and refuse."""
    if page is None or page.is_closed():
        return
    url = page.url
    if _page_url_permitted(url, config):
        return
    host = (urlparse(url).hostname or urlparse(url).scheme or "unknown").lower()
    try:
        page.goto("about:blank", timeout=5000)
    except Exception:  # noqa: BLE001
        pass
    raise PolicyDeniedError(
        f"The page ended up on '{host}', which is outside the browser allowlist (redirect or link). It was reset to about:blank.",
        code="DOMAIN_NOT_ALLOWLISTED",
        details={"hostname": host},
    )


def _guarded(action_fn: Any) -> Any:
    def wrapper(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> Any:
        _guard(page, cfg)
        try:
            return action_fn(eng, page, a, cfg)
        finally:
            _guard(eng.current() if eng.ctx is not None else None, cfg)

    return wrapper


# ---------------------------------------------------------------- element resolution
def _target_desc(args: dict[str, Any]) -> str:
    for k in ("ref", "selector", "text", "label", "placeholder"):
        if args.get(k):
            return f"{k}={args[k]}"
    return ""


def _resolve(page: Any, args: dict[str, Any], prefer_fields: bool = False) -> Any:
    desc = _target_desc(args)
    if not desc:
        raise SchemaValidationError("Provide one of: ref, selector, text, label, placeholder.", "ref")
    deadline = time.time() + 3.0
    while True:
        loc = _try_locators(page, args, prefer_fields)
        if loc is not None:
            return loc
        if time.time() > deadline:
            break
        page.wait_for_timeout(250)
    hint = " The ref may be stale: call browser_snapshot again." if args.get("ref") else ""
    raise StructuredMcpError("ELEMENT_NOT_FOUND", f"No visible element for {desc}.{hint}", http_status=404, rpc_code=-32000)


def _try_locators(page: Any, args: dict[str, Any], prefer_fields: bool) -> Any:
    makers: list[Any] = []
    if args.get("ref"):
        if not _REF_RE.match(args["ref"]):
            raise SchemaValidationError("Invalid ref format.", "ref")
        makers.append(lambda: page.locator(f'[data-mcp-ref="{args["ref"]}"]'))
    if args.get("selector"):
        makers.append(lambda: page.locator(args["selector"]))
    if args.get("label"):
        makers.append(lambda: page.get_by_label(args["label"]))
    if args.get("placeholder"):
        makers.append(lambda: page.get_by_placeholder(args["placeholder"]))
    t = args.get("text")
    if t:
        if prefer_fields:
            makers += [lambda: page.get_by_label(t), lambda: page.get_by_placeholder(t), lambda: page.get_by_role("textbox", name=t)]
        makers += [
            lambda: page.get_by_role("button", name=t),
            lambda: page.get_by_role("link", name=t),
            lambda: page.get_by_role("checkbox", name=t),
            lambda: page.get_by_role("tab", name=t),
            lambda: page.get_by_text(t),
        ]
    for mk in makers:
        try:
            loc = mk()
            if loc.count() > 0:
                return loc.first
        except Exception:  # noqa: BLE001
            continue
    return None


def _info(loc: Any) -> dict[str, Any]:
    return loc.evaluate(ELEMENT_INFO_JS)


def _is_secret_field(info: dict[str, Any]) -> bool:
    return info["type"] == "password" or info["ac"].startswith("cc-") or bool(_CARD_FIELD_RE.search(info["name"] + " " + info["id"]))


def _click_sensitivity(info: dict[str, Any], intent: str) -> str | None:
    if intent in _SENSITIVE_INTENTS:
        return f"intent:{intent}"
    buttonish = info["tag"] == "button" or info["role"] == "button" or (info["tag"] == "input" and info["type"] in ("submit", "button", "image"))
    if buttonish:
        for name, rx in (("payment", _FIN_RE), ("destructive", _DESTR_RE), ("publish/send", _PUB_RE)):
            if rx.search(info["text"]):
                return name
    if info["isSubmit"] and info["formSensitive"]:
        return "form-with-credentials"
    return None


# ---------------------------------------------------------------- actions (run inside the engine thread)
def _settle(page: Any) -> None:
    for state, ms in (("domcontentloaded", 2500), ("networkidle", 1500)):
        try:
            page.wait_for_load_state(state, timeout=ms)
        except Exception:  # noqa: BLE001
            pass


def _state(eng: Any, page: Any) -> dict[str, Any]:
    errs = [e for e in eng.logs.get(page, []) if e["kind"] in ("page-error", "console-error", "http-error", "request-failed", "blocked")]
    return {"url": page.url, "title": page.title()[:120], "recentErrors": len(errs)}


def _follow_new_page(eng: Any, page: Any, before: set[Any]) -> Any:
    new = [p for p in eng.ctx.pages if p not in before and not p.is_closed()]
    if new:
        eng.active = new[-1]
        _settle(eng.active)
        return eng.active
    return page


def act_navigate(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    url = validate_browser_url(a["url"], cfg.browser_domains, cfg.build_mode)
    try:
        resp = page.goto(url, wait_until="domcontentloaded", timeout=20000)
    except Exception as exc:  # noqa: BLE001
        if any(e["kind"] == "blocked" for e in eng.logs.get(page, [])):
            raise PolicyDeniedError("Navigation was blocked by the domain allowlist (possibly via redirect).", code="DOMAIN_NOT_ALLOWLISTED") from exc
        raise
    _settle(page)
    return {"ok": True, "status": resp.status if resp else None, **_state(eng, page)}


def act_click(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    loc = _resolve(page, a)
    info = _info(loc)
    reason = _click_sensitivity(info, a.get("intent", "interact"))
    if reason:
        _require_approval(
            "sensitive_click",
            f"Browser sensitive click ({reason}) on '{info['text'][:60] or info['tag']}' at {_host(page)}",
            {"element": f"{info['tag']}:{info['text'][:60]}", "host": _host(page), "reason": reason},
            a.get("approvalId", ""),
        )
    before = set(eng.ctx.pages)
    try:
        loc.scroll_into_view_if_needed(timeout=3000)
    except Exception:  # noqa: BLE001
        pass
    last: Exception | None = None
    mode = ""
    for mode in ("normal", "force", "js"):
        try:
            if mode == "normal":
                loc.click(timeout=5000, click_count=2 if a.get("doubleClick") else 1)
            elif mode == "force":
                loc.click(timeout=3000, force=True)
            else:
                loc.dispatch_event("click")
            last = None
            break
        except Exception as exc:  # noqa: BLE001
            last = exc
    if last is not None:
        raise StructuredMcpError("CLICK_FAILED", str(last).splitlines()[0][:300], http_status=400, rpc_code=-32000)
    page.wait_for_timeout(250)
    page = _follow_new_page(eng, page, before)
    _settle(page)
    return {"ok": True, "clicked": f"{info['tag']}:{info['text'][:60]}", "method": mode, "sensitiveApproved": bool(reason), **_state(eng, page)}


def act_type(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    loc = _resolve(page, a, prefer_fields=True)
    info = _info(loc)
    if _is_secret_field(info):
        raise PolicyDeniedError(
            "Password/card/OTP fields are never typed by the model. Enter it yourself once in the browser window "
            "(set MCP_BROWSER_HEADLESS=false); the persistent profile keeps the session.",
            code="SENSITIVE_FIELD_BLOCKED",
        )
    submit = bool(a.get("submit", False))
    if submit and (info["formSensitive"] or _click_sensitivity(info, "") or _FIN_RE.search(info["text"] or "")):
        _require_approval(
            "sensitive_type_submit",
            f"Browser form input + submit on '{(info['name'] or info['id'] or info['tag'])[:60]}' at {_host(page)}",
            {"element": f"{info['tag']}:{info['name'] or info['id']}", "host": _host(page)},
            a.get("approvalId", ""),
        )
    try:
        loc.scroll_into_view_if_needed(timeout=3000)
    except Exception:  # noqa: BLE001
        pass
    if a.get("append"):
        loc.press_sequentially(a["text"], delay=5)
    else:
        loc.fill(a["text"])
    if submit:
        loc.press("Enter")
        page.wait_for_timeout(250)
        _settle(page)
    return {"ok": True, "typedChars": len(a["text"]), "submitted": submit, **_state(eng, page)}


def act_press(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    key = a["key"]
    if not _KEY_RE.match(key):
        raise SchemaValidationError("Invalid key name.", "key")
    if a.get("ref") or a.get("selector") or a.get("text") or a.get("label") or a.get("placeholder"):
        _resolve(page, a, prefer_fields=True).focus()
    if key.lower() in ("enter", "return"):
        focused = page.locator(":focus")
        if focused.count() > 0:
            info = _info(focused.first)
            if info["formSensitive"] or _is_secret_field(info):
                _require_approval(
                    "sensitive_type_submit",
                    f"Press Enter inside a credentials/payment form at {_host(page)}",
                    {"element": f"{info['tag']}:{info['name'] or info['id']}", "host": _host(page)},
                    a.get("approvalId", ""),
                )
    page.keyboard.press(key)
    page.wait_for_timeout(200)
    _settle(page)
    return {"ok": True, "pressed": key, **_state(eng, page)}


def act_wait(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    timeout = int(a.get("timeoutMs", 8000))
    if a.get("text"):
        page.get_by_text(a["text"]).first.wait_for(state="visible", timeout=timeout)
    elif a.get("selector"):
        page.locator(a["selector"]).first.wait_for(state="visible", timeout=timeout)
    elif a.get("ms"):
        page.wait_for_timeout(min(int(a["ms"]), 10000))
    else:
        _settle(page)
    return {"ok": True, **_state(eng, page)}


def act_scroll(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    d = a.get("direction", "down")
    amt = int(a.get("amount", 700))
    if d == "top":
        page.evaluate("window.scrollTo(0, 0)")
    elif d == "bottom":
        page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
    else:
        page.mouse.wheel(0, amt if d == "down" else -amt)
    page.wait_for_timeout(150)
    pos = page.evaluate("({y: Math.round(scrollY), h: document.documentElement.scrollHeight, vh: innerHeight})")
    return {"ok": True, "scroll": pos}


def act_snapshot(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    _settle(page)
    elements = page.evaluate(SNAPSHOT_JS, int(a.get("maxElements", 120)))
    out: dict[str, Any] = {"ok": True, **_state(eng, page), "elementCount": len(elements), "elements": elements}
    if a.get("includeText", True):
        out["text"] = page.inner_text("body")[:3000]
    return out


def act_fill_form(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    results: list[dict[str, Any]] = []
    for f in a["fields"]:
        if not isinstance(f, dict):
            raise SchemaValidationError("Each field must be an object.", "fields")
        target = {k: f.get(k) for k in ("ref", "selector", "label", "placeholder", "text")}
        loc = _resolve(page, target, prefer_fields=True)
        info = _info(loc)
        if _is_secret_field(info):
            raise PolicyDeniedError("Password/card/OTP fields are never filled by the model.", code="SENSITIVE_FIELD_BLOCKED")
        if "option" in f:
            loc.select_option(label=str(f["option"]))
        elif "checked" in f:
            loc.set_checked(bool(f["checked"]))
        else:
            loc.fill(str(f.get("value", "")))
        results.append({"field": _target_desc(target), "ok": True})
    return {"ok": True, "filled": results, **_state(eng, page)}


def act_extract(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    sel = a.get("selector", "body")
    text = page.locator(sel).first.inner_text()[: int(a.get("maxChars", 6000))]
    return {"ok": True, **_state(eng, page), "text": text}


def act_diagnose(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    _settle(page)
    dom = page.evaluate(DIAGNOSE_JS)
    runtime = list(eng.logs.get(page, []))
    findings = list(dom["findings"])
    kinds = {k: [e for e in runtime if e["kind"] == k] for k in {e["kind"] for e in runtime}}
    sev = {"page-error": "high", "console-error": "high", "http-error": "high", "request-failed": "medium", "console-warning": "low", "blocked": "info"}
    for kind, items in kinds.items():
        findings.append({"severity": sev.get(kind, "low"), "kind": kind, "detail": " | ".join(i["text"] for i in items[:4]), "count": len(items)})
    order = {"high": 0, "medium": 1, "low": 2, "info": 3}
    findings.sort(key=lambda f: order.get(f["severity"], 9))
    return {"ok": True, **_state(eng, page), "perf": dom["perf"], "findingCount": len(findings), "findings": findings,
            "hint": "Fix high-severity findings first (runtime errors, broken images/requests), then accessibility gaps."}


def act_screenshot(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    out_path = _resolve_screenshot_path(a.get("filename", "browser-capture.png"), cfg)
    page.screenshot(path=str(out_path), full_page=bool(a.get("fullPage", False)))
    return {"ok": True, "savedPath": str(out_path), **_state(eng, page)}


def act_tabs(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    action = a["action"]
    pages = [p for p in eng.ctx.pages if not p.is_closed()]
    if action == "list":
        return {"ok": True, "tabs": [{"index": i, "url": p.url, "title": p.title()[:80], "active": p is page} for i, p in enumerate(pages)]}
    if action == "new":
        raw = a.get("url", "").strip()
        if not raw:
            raise SchemaValidationError("Field 'url' is required when action='new'.", "url")
        url = validate_browser_url(raw, cfg.browser_domains, cfg.build_mode)
        newp = eng.ctx.new_page()
        eng.active = newp
        newp.goto(url, wait_until="domcontentloaded", timeout=20000)
        _settle(newp)
        return {"ok": True, "action": "new", **_state(eng, newp)}
    idx = int(a.get("index", -1))
    if idx < 0 or idx >= len(pages):
        raise SchemaValidationError("Valid tab 'index' required (see action=list).", "index")
    if action == "switch":
        eng.active = pages[idx]
        pages[idx].bring_to_front()
        return {"ok": True, "action": "switch", **_state(eng, pages[idx])}
    if action == "close":
        pages[idx].close()
        return {"ok": True, "action": "close", "remaining": len(pages) - 1}
    raise SchemaValidationError(f"Unsupported tabs action: {action}", "action")


_STEP_ACTIONS = {
    "navigate": act_navigate, "click": act_click, "type": act_type, "press": act_press,
    "wait": act_wait, "scroll": act_scroll, "fill_form": act_fill_form, "extract": act_extract,
}


def act_run_steps(eng: Any, page: Any, a: dict[str, Any], cfg: ServerConfig) -> dict[str, Any]:
    steps = a["steps"]
    results: list[dict[str, Any]] = []
    for i, step in enumerate(steps):
        if not isinstance(step, dict) or step.get("action") not in _STEP_ACTIONS:
            raise SchemaValidationError(f"Step {i}: 'action' must be one of {sorted(_STEP_ACTIONS)}.", "steps")
        params = {k: v for k, v in step.items() if k != "action"}
        try:
            res = _guarded(_STEP_ACTIONS[step["action"]])(eng, eng.current(), params, cfg)
            results.append({"step": i, "action": step["action"], **res})
        except ApprovalRequiredError as exc:
            return {"ok": False, "stoppedAtStep": i, "needsApproval": exc.details, "message": exc.message, "results": results}
        except StructuredMcpError as exc:
            results.append({"step": i, "action": step["action"], "ok": False, "error": exc.code, "message": exc.message})
            if a.get("stopOnError", True):
                return {"ok": False, "stoppedAtStep": i, "results": results}
    return {"ok": True, "completed": len(results), "results": results, **_state(eng, eng.current())}


def _make_handler(action_fn: Any) -> Any:
    safe_fn = _guarded(action_fn)

    def handler(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
        return _exec(config, lambda eng, page: safe_fn(eng, page, args, config))

    return handler


# ---------------------------------------------------------------- tool specs
_TARGET_PROPS: dict[str, Any] = {
    "ref": {"type": "string", "maxLength": 8, "pattern": r"^e[0-9]{1,4}$"},
    "selector": {"type": "string", "maxLength": 300},
    "text": {"type": "string", "maxLength": 200},
    "label": {"type": "string", "maxLength": 200},
    "placeholder": {"type": "string", "maxLength": 200},
}


def _spec(name: str, desc: str, risk: str, props: dict[str, Any], fn: Any, required: list[str] | None = None) -> ToolSpec:
    schema: dict[str, Any] = {"type": "object", "additionalProperties": False, "properties": props}
    if required:
        schema["required"] = required
    return ToolSpec(
        name=name, description=desc, risk_level=risk, module="m3", input_schema=schema,  # type: ignore[arg-type]
        handler=_make_handler(fn), rate_limit_per_min=300,
    )


def get_tools(config: ServerConfig) -> list[ToolSpec]:
    if not config.enable_m3 or config.build_mode == "public":
        return []
    appr = {"approvalId": {"type": "string", "default": "", "maxLength": 40}}
    return [
        _spec("browser_navigate", "Open a URL (allowlisted) and wait until usable; returns status, title and recent runtime errors.", "read",
              {"url": {"type": "string", "minLength": 4, "maxLength": 2000}}, act_navigate, ["url"]),
        _spec("browser_snapshot", "Fast page map: every visible interactive element with a ref (e1, e2...), plus page text. Use refs in click/type.", "read",
              {"maxElements": {"type": "integer", "default": 120, "minimum": 10, "maximum": 200}, "includeText": {"type": "boolean", "default": True}}, act_snapshot),
        _spec("browser_click", "Click by ref/selector/text/label with auto-wait, auto-scroll and fallbacks. Payment/delete/publish/credential-form clicks need approval.", "write",
              {**_TARGET_PROPS, "intent": {"type": "string", "default": "interact", "enum": ["interact", "submit_form", "login", "purchase", "publish"]},
               "doubleClick": {"type": "boolean", "default": False}, **appr}, act_click),
        _spec("browser_type", "Fill a field (replaces content; append=true to add). Password/card/OTP fields are blocked. Submitting a credentials/payment form needs approval.", "write",
              {**_TARGET_PROPS, "text": {"type": "string", "maxLength": 5000}, "append": {"type": "boolean", "default": False},
               "submit": {"type": "boolean", "default": False}, **appr}, act_type, ["text"]),
        _spec("browser_fill_form", "Fill many fields at once: fields=[{label|ref|placeholder|selector, value | option | checked}].", "write",
              {"fields": {"type": "array", "maxItems": 40, "items": {"type": "object"}}}, act_fill_form, ["fields"]),
        _spec("browser_press", "Press a key (Enter, Escape, Tab, Control+a ...), optionally after focusing a target.", "write",
              {**_TARGET_PROPS, "key": {"type": "string", "maxLength": 40}, **appr}, act_press, ["key"]),
        _spec("browser_wait", "Wait for text/selector to be visible, a fixed time (max 10 s), or the page to settle.", "read",
              {"text": {"type": "string", "maxLength": 200}, "selector": {"type": "string", "maxLength": 300},
               "ms": {"type": "integer", "minimum": 0, "maximum": 10000}, "timeoutMs": {"type": "integer", "default": 8000, "minimum": 500, "maximum": 20000}}, act_wait),
        _spec("browser_scroll", "Scroll the page: down/up/top/bottom.", "read",
              {"direction": {"type": "string", "default": "down", "enum": ["down", "up", "top", "bottom"]},
               "amount": {"type": "integer", "default": 700, "minimum": 50, "maximum": 5000}}, act_scroll),
        _spec("browser_extract", "Read visible text of the page or a selector.", "read",
              {"selector": {"type": "string", "default": "body", "maxLength": 300}, "maxChars": {"type": "integer", "default": 6000, "minimum": 100, "maximum": 20000}}, act_extract),
        _spec("browser_diagnose", "Find errors and gaps on the current page: console/page errors, failed requests, HTTP errors, broken images, dead links, missing labels/alt/title/viewport, overflow, load timing.", "read",
              {}, act_diagnose),
        _spec("browser_run_steps", "Run up to 25 steps in ONE call (navigate/click/type/press/wait/scroll/fill_form/extract). Stops at an approval gate or error.", "write",
              {"steps": {"type": "array", "maxItems": 25, "items": {"type": "object"}}, "stopOnError": {"type": "boolean", "default": True}}, act_run_steps, ["steps"]),
        _spec("browser_screenshot", "Save a PNG of the page to the artifacts folder.", "read",
              {"filename": {"type": "string", "default": "browser-capture.png", "maxLength": 120}, "fullPage": {"type": "boolean", "default": False}}, act_screenshot),
        _spec("browser_tabs", "List, open (new), switch or close tabs by index.", "read",
              {"action": {"type": "string", "enum": ["list", "new", "switch", "close"]}, "url": {"type": "string", "default": "", "maxLength": 2000},
               "index": {"type": "integer", "minimum": 0, "maximum": 50}}, act_tabs, ["action"]),
    ]
