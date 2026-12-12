"""
Unified modular tool registry, schema validator, per-tool rate limiter,
structured error handler, and redacted audit dispatcher.
"""

from __future__ import annotations
import importlib
from typing import Any

from audit import SlidingRateLimiter, audit_tool_call
from config import ServerConfig, load_config
from modules.base import ToolSpec
from modules import m1_core
from schemas import (
    PolicyDeniedError,
    RateLimitExceededError,
    StructuredMcpError,
    validate_tool_args,
)

_TOOL_RATE_LIMITER = SlidingRateLimiter(max_requests=60, window_seconds=60)


def _load_optional_module_tools(module_path: str, config: ServerConfig) -> list[ToolSpec]:
    try:
        mod = importlib.import_module(module_path)
    except ModuleNotFoundError:
        return []
    getter = getattr(mod, "get_tools", None)
    if callable(getter):
        return list(getter(config))
    return []


def collect_tools(config: ServerConfig) -> list[ToolSpec]:
    tools: list[ToolSpec] = []

    if config.enable_m1:
        m1_tools = m1_core.get_tools(config)
        if config.build_mode == "public":
            m1_tools = [t for t in m1_tools if t.read_only_public]
        tools.extend(m1_tools)

    # Public read-only build MUST exclude M2-M5 completely.
    if config.build_mode != "public":
        if config.enable_m2:
            tools.extend(_load_optional_module_tools("modules.m2_device", config))
        if config.enable_m3:
            tools.extend(_load_optional_module_tools("modules.m3_browser", config))
        if config.enable_m4:
            tools.extend(_load_optional_module_tools("modules.m4_business", config))
        if config.enable_m5_desktop:
            tools.extend(_load_optional_module_tools("modules.m5_desktop", config))

    return tools


def get_tool_map(config: ServerConfig) -> dict[str, ToolSpec]:
    return {t.name: t for t in collect_tools(config)}


def list_mcp_tools(
    local_exec_allowed: bool | None = None,
    build_mode: str | None = None,
) -> list[dict[str, Any]]:
    cfg = load_config(build_mode_override=build_mode)
    specs = collect_tools(cfg)
    if local_exec_allowed is False:
        specs = [s for s in specs if s.name not in ("terminal_execute", "db_query")]
    return [spec.to_mcp_definition() for spec in specs]


def dispatch_tool(
    name: str,
    raw_args: dict[str, Any] | None,
    *,
    local_exec_allowed: bool | None = None,
    build_mode: str | None = None,
    actor: str = "mcp-client",
    config: ServerConfig | None = None,
) -> Any:
    cfg = config or load_config(build_mode_override=build_mode)
    tool_map = get_tool_map(cfg)
    spec = tool_map.get(name)

    if spec is None:
        audit_tool_call(name, "denied", raw_args, risk_level="unknown", actor=actor, error_note="Tool disabled or unknown in active build mode")
        raise PolicyDeniedError(
            f"Tool '{name}' is disabled or unavailable in build mode '{cfg.build_mode}'.",
            code="TOOL_DISABLED",
            details={"tool": name, "buildMode": cfg.build_mode},
        )

    if local_exec_allowed is False and name in ("terminal_execute", "db_query"):
        audit_tool_call(name, "denied", raw_args, risk_level=spec.risk_level, actor=actor, error_note="Local exec flag disabled")
        raise PolicyDeniedError(
            f"Tool '{name}' requires local-only mode with explicit execution flags.",
            code="LOCAL_EXEC_DISABLED",
        )

    limit = spec.rate_limit_per_min or cfg.per_tool_rate_limit
    if not _TOOL_RATE_LIMITER.allow(f"{name}:{actor}", max_override=limit):
        audit_tool_call(name, "denied", raw_args, risk_level=spec.risk_level, actor=actor, error_note="Per-tool rate limit exceeded")
        raise RateLimitExceededError(name, limit)

    try:
        validated = validate_tool_args(spec.input_schema, raw_args)
        result = spec.handler(validated, cfg)
        audit_tool_call(name, "ok", validated, risk_level=spec.risk_level, actor=actor)
        return result
    except StructuredMcpError as exc:
        audit_tool_call(name, "denied", raw_args, risk_level=spec.risk_level, actor=actor, error_note=exc.message)
        raise
    except PermissionError as exc:
        audit_tool_call(name, "denied", raw_args, risk_level=spec.risk_level, actor=actor, error_note=str(exc))
        raise PolicyDeniedError(str(exc)) from exc
    except Exception as exc:
        audit_tool_call(name, "error", raw_args, risk_level=spec.risk_level, actor=actor, error_note=str(exc))
        raise StructuredMcpError(
            code="TOOL_EXECUTION_ERROR",
            message=str(exc),
            http_status=400,
            rpc_code=-32000,
        ) from exc
