"""
Redacted audit logging and sliding-window rate limiting shared across MCP modules.
Never persists bearer tokens, API keys, passwords, or raw private text/content payloads.
"""

from __future__ import annotations
import json
import re
import threading
import time
from typing import Any

from db_manager import add_log

_SENSITIVE_KEY_RE = re.compile(
    r"token|secret|password|authorization|bearer|api_?key|credential|content|value|text|body|proposal",
    re.I,
)
_BEARER_VALUE_RE = re.compile(r"Bearer\s+\S+", re.I)


class SlidingRateLimiter:
    def __init__(self, max_requests: int = 60, window_seconds: int = 60) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._lock = threading.Lock()
        self._buckets: dict[str, tuple[int, float]] = {}

    def allow(self, key: str, max_override: int | None = None) -> bool:
        limit = max_override if max_override is not None else self.max_requests
        now = time.monotonic()
        with self._lock:
            count, reset_at = self._buckets.get(key, (0, now + self.window_seconds))
            if now >= reset_at:
                count = 0
                reset_at = now + self.window_seconds
            count += 1
            self._buckets[key] = (count, reset_at)
            if len(self._buckets) > 2000:
                expired = [k for k, (_, exp) in self._buckets.items() if now >= exp]
                for k in expired:
                    del self._buckets[k]
            return count <= limit


def sanitize_audit_args(args: dict[str, Any] | None) -> str:
    if not isinstance(args, dict) or not args:
        return "args={}"
    safe: dict[str, Any] = {}
    for k, v in args.items():
        ks = str(k)
        if _SENSITIVE_KEY_RE.search(ks):
            safe[ks] = "[REDACTED]"
        elif isinstance(v, str):
            safe[ks] = _BEARER_VALUE_RE.sub("Bearer [REDACTED]", v)[:80]
        elif isinstance(v, (int, float, bool)):
            safe[ks] = v
        elif isinstance(v, list):
            safe[ks] = f"[list:{len(v)}]"
        else:
            safe[ks] = type(v).__name__
    return json.dumps(safe, ensure_ascii=False)[:220]


def audit_tool_call(
    tool_name: str,
    status: str,
    args: dict[str, Any] | None,
    risk_level: str = "read",
    actor: str = "mcp-client",
    error_note: str = "",
) -> None:
    try:
        level = "INFO" if status == "ok" else "WARN"
        detail = f"tool={tool_name} risk={risk_level} status={status} {sanitize_audit_args(args)}"
        if error_note:
            clean_err = _BEARER_VALUE_RE.sub("Bearer [REDACTED]", error_note)[:120]
            detail = f"{detail} note={clean_err}"
        add_log(level, "mcp-tool", actor, f"TOOL_CALL_{status.upper()}", detail)
    except Exception:
        # Audit logging failure must never expose tokens or tracebacks
        pass
