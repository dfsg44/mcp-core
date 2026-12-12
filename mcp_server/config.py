"""
Centralized configuration & feature flags for the unified modular Python MCP server.
All settings are read dynamically from environment variables so unit tests and
runtime modes (public / cloud / local) remain cleanly isolated.
"""

from __future__ import annotations
import os
from dataclasses import dataclass
from pathlib import Path

DEFAULT_COMMAND_ALLOWLIST = (
    "ls",
    "cat",
    "head",
    "tail",
    "wc",
    "pwd",
    "whoami",
    "uname",
    "df",
    "uptime",
    "ps",
    "date",
    "python3",
    "git",
)

DEFAULT_BROWSER_DOMAINS = (
    "localhost",
    "127.0.0.1",
    "example.com",
    "youtube.com",
    "www.youtube.com",
    "github.com",
    "docs.python.org",
)


def _env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _env_int(name: str, default: int, minimum: int = 1, maximum: int = 10_000) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        val = int(raw.strip())
    except ValueError:
        return default
    return max(minimum, min(val, maximum))


def resolve_build_mode() -> str:
    mode = os.environ.get("MCP_BUILD_MODE", "cloud").strip().lower()
    if mode in ("public", "public-readonly"):
        return "public"
    if mode == "local":
        return "local"
    return "cloud"


def get_workspace_root() -> Path:
    env_root = os.environ.get("MCP_WORKSPACE_ROOT", "").strip()
    if env_root:
        return Path(env_root).resolve()
    return Path(__file__).resolve().parent.parent


def get_allowed_roots() -> list[Path]:
    raw = os.environ.get("MCP_ALLOWED_ROOTS", "").strip()
    if not raw:
        return [get_workspace_root()]
    sep = os.pathsep if os.pathsep in raw else ","
    roots: list[Path] = []
    for item in raw.split(sep):
        cleaned = item.strip()
        if cleaned:
            roots.append(Path(cleaned).resolve())
    return roots or [get_workspace_root()]


def get_command_allowlist() -> tuple[str, ...]:
    raw = os.environ.get("MCP_COMMAND_ALLOWLIST", "").strip()
    if not raw:
        return DEFAULT_COMMAND_ALLOWLIST
    items = [part.strip() for part in raw.split(",") if part.strip()]
    return tuple(items) if items else DEFAULT_COMMAND_ALLOWLIST


def get_browser_domain_allowlist() -> tuple[str, ...]:
    raw = os.environ.get("MCP_BROWSER_ALLOWED_DOMAINS", "").strip()
    if not raw:
        return DEFAULT_BROWSER_DOMAINS
    items = [part.strip().lower() for part in raw.split(",") if part.strip()]
    return tuple(items) if items else DEFAULT_BROWSER_DOMAINS


@dataclass(frozen=True)
class ServerConfig:
    build_mode: str
    enable_m1: bool
    enable_m2: bool
    enable_m3: bool
    enable_m4: bool
    enable_m5_desktop: bool
    enable_terminal: bool
    enable_local_exec: bool
    host: str
    port: int
    workspace_root: Path
    allowed_roots: tuple[Path, ...]
    command_allowlist: tuple[str, ...]
    browser_domains: tuple[str, ...]
    per_tool_rate_limit: int
    terminal_timeout_sec: int


def load_config(build_mode_override: str | None = None, host_override: str | None = None) -> ServerConfig:
    mode = (build_mode_override or resolve_build_mode()).strip().lower()
    if mode not in ("public", "cloud", "local"):
        mode = "cloud"

    host = (host_override or os.environ.get("DAEMON_HOST") or os.environ.get("HOST") or "127.0.0.1").strip()
    port = _env_int("DAEMON_PORT", _env_int("MCP_PORT", 8765, 1, 65535), 1, 65535)
    is_public = mode == "public"
    is_local = mode == "local"

    enable_m1 = _env_bool("MCP_ENABLE_M1", True)
    # Public read-only build MUST exclude M2-M5 cleanly.
    enable_m2 = False if is_public else _env_bool("MCP_ENABLE_M2", True)
    enable_m3 = False if is_public else _env_bool("MCP_ENABLE_M3", False)
    enable_m4 = False if is_public else _env_bool("MCP_ENABLE_M4", False)
    # Optional desktop control is strictly off by default and allowed only in local mode.
    enable_m5_desktop = (is_local and _env_bool("MCP_ENABLE_M5_DESKTOP", False))

    # Terminal execution is OFF by default in every mode and never enabled in public builds.
    enable_terminal = (not is_public) and enable_m2 and _env_bool("MCP_ENABLE_TERMINAL", False)
    enable_local_exec = is_local and _env_bool("MCP_ENABLE_LOCAL_EXEC", False) and host in ("127.0.0.1", "::1", "localhost")

    return ServerConfig(
        build_mode=mode,
        enable_m1=enable_m1,
        enable_m2=enable_m2,
        enable_m3=enable_m3,
        enable_m4=enable_m4,
        enable_m5_desktop=enable_m5_desktop,
        enable_terminal=enable_terminal,
        enable_local_exec=enable_local_exec,
        host=host,
        port=port,
        workspace_root=get_workspace_root(),
        allowed_roots=tuple(get_allowed_roots()),
        command_allowlist=get_command_allowlist(),
        browser_domains=get_browser_domain_allowlist(),
        per_tool_rate_limit=_env_int("MCP_TOOL_RATE_LIMIT", 60, 1, 5000),
        terminal_timeout_sec=_env_int("MCP_TERMINAL_TIMEOUT_SEC", 15, 1, 120),
    )
