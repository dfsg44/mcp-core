"""
M5 Optional Desktop Control Module:
Screenshot, mouse click, and keyboard input via xdotool/scrot.
Strictly OFF by default (MCP_ENABLE_M5_DESKTOP=false) and allowed only in local mode.
Never uses shell=True and never logs typed text.
"""

from __future__ import annotations
import shutil
import subprocess
from pathlib import Path
from typing import Any

from config import ServerConfig
from modules.base import ToolSpec
from schemas import PolicyDeniedError, StructuredMcpError

_BUTTON_MAP = {"left": "1", "middle": "2", "right": "3"}


def _ensure_enabled(config: ServerConfig) -> None:
    if not config.enable_m5_desktop or config.build_mode != "local":
        raise PolicyDeniedError(
            "Optional desktop control (M5) is disabled by default (requires MCP_BUILD_MODE=local and MCP_ENABLE_M5_DESKTOP=true).",
            code="DESKTOP_CONTROL_DISABLED",
        )


def _run_desktop_cmd(argv: list[str], tool_name: str) -> None:
    completed = subprocess.run(argv, shell=False, capture_output=True, text=True, timeout=15)
    if completed.returncode != 0:
        raise StructuredMcpError(
            "DESKTOP_ACTION_FAILED",
            completed.stderr.strip() or f"Desktop tool '{tool_name}' failed.",
            http_status=400,
            rpc_code=-32000,
        )


def _handle_desktop_screenshot(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    _ensure_enabled(config)
    tool_bin = shutil.which("scrot") or shutil.which("import")
    if not tool_bin:
        raise StructuredMcpError(
            "DESKTOP_TOOL_UNAVAILABLE",
            "No desktop screenshot utility (scrot or ImageMagick import) found on PATH.",
            http_status=503,
            rpc_code=-32000,
        )
    artifacts = (config.allowed_roots[0] / ".mcp_artifacts").resolve()
    artifacts.mkdir(parents=True, exist_ok=True)
    clean_name = Path(args.get("filename", "desktop-capture.png").strip()).name or "desktop-capture.png"
    if not clean_name.lower().endswith(".png"):
        clean_name = f"{clean_name}.png"
    target = (artifacts / clean_name).resolve()
    if artifacts not in target.parents:
        raise PolicyDeniedError("Screenshot path escapes artifacts directory.", code="PATH_OUTSIDE_ALLOWED_ROOTS")

    argv = [tool_bin, str(target)] if Path(tool_bin).name == "scrot" else [tool_bin, "-window", "root", str(target)]
    _run_desktop_cmd(argv, Path(tool_bin).name)
    return {"ok": True, "savedPath": str(target), "shellUsed": False}


def _handle_desktop_click(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    _ensure_enabled(config)
    xdotool = shutil.which("xdotool")
    if not xdotool:
        raise StructuredMcpError(
            "DESKTOP_TOOL_UNAVAILABLE",
            "xdotool is not installed on this host.",
            http_status=503,
            rpc_code=-32000,
        )
    x = int(args["x"])
    y = int(args["y"])
    button = _BUTTON_MAP[args.get("button", "left")]
    _run_desktop_cmd([xdotool, "mousemove", "--sync", str(x), str(y), "click", button], "xdotool")
    return {"ok": True, "x": x, "y": y, "button": args.get("button", "left"), "shellUsed": False}


def _handle_desktop_type(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    _ensure_enabled(config)
    xdotool = shutil.which("xdotool")
    if not xdotool:
        raise StructuredMcpError(
            "DESKTOP_TOOL_UNAVAILABLE",
            "xdotool is not installed on this host.",
            http_status=503,
            rpc_code=-32000,
        )
    text = args["text"]
    delay_ms = int(args.get("delayMs", 12))
    _run_desktop_cmd([xdotool, "type", "--delay", str(delay_ms), "--clearmodifiers", "--", text], "xdotool")
    return {"ok": True, "typedChars": len(text), "shellUsed": False}


def get_tools(config: ServerConfig) -> list[ToolSpec]:
    if not config.enable_m5_desktop or config.build_mode != "local":
        return []

    return [
        ToolSpec(
            name="desktop_screenshot",
            description="Capture a desktop screenshot into workspace artifacts when M5 is explicitly enabled.",
            risk_level="read",
            module="m5",
            rate_limit_per_min=20,
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {"filename": {"type": "string", "default": "desktop-capture.png", "maxLength": 120}},
            },
            handler=_handle_desktop_screenshot,
        ),
        ToolSpec(
            name="desktop_click",
            description="Dispatch a mouse click via xdotool (shell=False) when M5 is explicitly enabled.",
            risk_level="destructive",
            module="m5",
            rate_limit_per_min=30,
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "x": {"type": "integer", "minimum": 0, "maximum": 10000},
                    "y": {"type": "integer", "minimum": 0, "maximum": 10000},
                    "button": {"type": "string", "enum": ["left", "middle", "right"], "default": "left"},
                },
                "required": ["x", "y"],
            },
            handler=_handle_desktop_click,
        ),
        ToolSpec(
            name="desktop_type",
            description="Dispatch keyboard text via xdotool (shell=False, redacted audit log) when M5 is explicitly enabled.",
            risk_level="destructive",
            module="m5",
            rate_limit_per_min=30,
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "text": {"type": "string", "minLength": 1, "maxLength": 2000},
                    "delayMs": {"type": "integer", "default": 12, "minimum": 0, "maximum": 500},
                },
                "required": ["text"],
            },
            handler=_handle_desktop_type,
        ),
    ]
