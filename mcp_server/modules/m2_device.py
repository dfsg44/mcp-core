"""
M2 Device Module:
- Filesystem (list, read, write, move, delete) strictly inside configurable allowed roots
- Process list and live system metrics
- Terminal execution OFF by default, non-shell (shell=False), strict allowlist, timeout,
  and approval queue gate for any non-allowlisted command
- SQLite service registry (explicitly registry-only metadata)
"""

from __future__ import annotations
import json
import os
import re
import shlex
import shutil
import subprocess
from pathlib import Path
from typing import Any

import db_manager
from config import ServerConfig
from modules.base import ToolSpec
from schemas import ApprovalRequiredError, PolicyDeniedError, SchemaValidationError
from system_bridge import get_running_processes, get_system_metrics, validate_local_command

_SHELL_META_RE = re.compile(r"[;&|`$<>]")

_SECRET_ENV_MARKERS = ("TOKEN", "SECRET", "KEY", "PASSWORD", "CREDENTIAL", "MCP_")
_PATH_ARG_BINARIES = {"cat", "head", "tail", "wc", "ls", "file", "stat", "du"}
_GIT_READONLY = {"status", "log", "diff", "show", "branch", "rev-parse", "describe", "ls-files", "remote"}
_GIT_BAD_FLAGS = ("-c", "--exec-path", "--upload-pack", "--receive-pack", "--output", "--ext-diff", "--config-env", "-C", "--git-dir", "--work-tree")
_FIND_BAD_FLAGS = ("-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprintf", "-fls")


def _scrubbed_env() -> dict[str, str]:
    env = {
        k: v
        for k, v in os.environ.items()
        if not any(marker in k.upper() for marker in _SECRET_ENV_MARKERS)
    }
    env["PYTHONIOENCODING"] = "utf-8"
    return env


def _inside_roots(raw: str, config: ServerConfig) -> bool:
    roots = [r.resolve() for r in config.allowed_roots] or [config.workspace_root.resolve()]
    cand = Path(raw).expanduser()
    if not cand.is_absolute():
        cand = roots[0] / cand
    cand = cand.resolve()
    return any(cand == r or r in cand.parents for r in roots)


def enforce_arg_policy(binary: str, argv: list[str], config: ServerConfig) -> None:
    """Allowlisting a binary name is not enough: block interpreter/exec escape hatches and out-of-root paths."""
    args = argv[1:]

    if binary in _PATH_ARG_BINARIES:
        for a in args:
            if a.startswith("-"):
                continue
            if not _inside_roots(a, config):
                raise PolicyDeniedError(f"Path argument '{a}' is outside allowed roots.", code="ARG_PATH_OUTSIDE_ROOTS")

    if binary.startswith("python"):
        if not args or args[0] in ("--version", "-V"):
            return
        if args[0].startswith("-"):
            raise PolicyDeniedError("Interpreter flags (-c, -m, -i ...) are blocked; only script files inside allowed roots may run.", code="INTERPRETER_FLAG_BLOCKED")
        if not args[0].endswith(".py") or not _inside_roots(args[0], config):
            raise PolicyDeniedError("Only .py scripts inside allowed roots may be run.", code="INTERPRETER_SCRIPT_BLOCKED")
        return

    if binary == "git":
        for a in args:
            if a in _GIT_BAD_FLAGS or a.startswith(("-c", "--exec", "--upload-pack", "--output", "--config-env")):
                raise PolicyDeniedError(f"git flag '{a}' is blocked.", code="GIT_FLAG_BLOCKED")
        sub = next((a for a in args if not a.startswith("-")), "")
        if sub not in _GIT_READONLY:
            raise PolicyDeniedError(f"git subcommand '{sub or '?'}' is not allowed (read-only subcommands only).", code="GIT_SUBCOMMAND_BLOCKED")
        return

    if binary == "find":
        for a in args:
            if a in _FIND_BAD_FLAGS:
                raise PolicyDeniedError(f"find action '{a}' is blocked.", code="FIND_ACTION_BLOCKED")

    if binary in ("sh", "bash", "zsh", "dash", "env", "xargs", "nohup", "sudo", "su", "perl", "ruby", "node", "awk", "sed"):
        raise PolicyDeniedError(f"'{binary}' can execute arbitrary code and is blocked even if allowlisted.", code="BINARY_BLOCKED")


def _resolve_in_allowed_roots(raw_path: str, config: ServerConfig, allow_root_itself: bool = True) -> tuple[Path, Path]:
    if "\x00" in raw_path:
        raise PolicyDeniedError("Null bytes are disallowed in filesystem paths.", code="INVALID_PATH")

    clean = raw_path.strip()
    roots = [r.resolve() for r in config.allowed_roots]
    if not roots:
        roots = [config.workspace_root.resolve()]

    candidate = Path(clean) if clean else roots[0]
    if not candidate.is_absolute():
        rel_clean = clean.lstrip("/")
        resolved = (roots[0] / rel_clean).resolve()
    else:
        resolved = candidate.resolve()

    for root in roots:
        if resolved == root:
            if not allow_root_itself:
                raise PolicyDeniedError("Cannot modify or delete an allowed root directory itself.", code="PROTECTED_ROOT")
            return resolved, root
        if root in resolved.parents:
            return resolved, root

    raise PolicyDeniedError(
        f"Path '{raw_path}' escapes configured allowed roots.",
        code="PATH_OUTSIDE_ALLOWED_ROOTS",
    )


def _handle_fs_list(args: dict[str, Any], config: ServerConfig) -> list[dict[str, Any]]:
    raw_path = args.get("path", "")
    target, matched_root = _resolve_in_allowed_roots(raw_path, config, allow_root_itself=True)
    if not target.is_dir():
        raise FileNotFoundError(f"Directory not found: {raw_path or '.'}")

    ignore = {"node_modules", ".git", "__pycache__", ".playwright-cli", "dist", ".aistudio"}
    items: list[dict[str, Any]] = []
    for entry in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
        if entry.name in ignore:
            continue
        stat = entry.stat()
        rel = str(entry.relative_to(matched_root)).replace("\\", "/")
        items.append(
            {
                "name": entry.name,
                "path": rel,
                "type": "directory" if entry.is_dir() else "file",
                "size": stat.st_size if entry.is_file() else 0,
                "modifiedAt": int(stat.st_mtime * 1000),
            }
        )
    return items


def _handle_fs_read(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    raw_path = args["path"]
    target, matched_root = _resolve_in_allowed_roots(raw_path, config, allow_root_itself=False)
    if not target.is_file():
        raise FileNotFoundError(f"File not found: {raw_path}")
    size = target.stat().st_size
    if size > 512 * 1024:
        raise SchemaValidationError("File exceeds 512KB read preview limit.", "path")
    return {
        "path": str(target.relative_to(matched_root)).replace("\\", "/"),
        "size": size,
        "content": target.read_text(encoding="utf-8", errors="replace"),
    }


def _handle_fs_write(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    raw_path = args["path"]
    content = args["content"]
    target, matched_root = _resolve_in_allowed_roots(raw_path, config, allow_root_itself=False)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    return {
        "path": str(target.relative_to(matched_root)).replace("\\", "/"),
        "size": len(content.encode("utf-8")),
        "saved": True,
    }


def _handle_fs_move(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    src_raw = args["sourcePath"]
    dst_raw = args["destinationPath"]
    src_path, src_root = _resolve_in_allowed_roots(src_raw, config, allow_root_itself=False)
    dst_path, dst_root = _resolve_in_allowed_roots(dst_raw, config, allow_root_itself=False)
    if not src_path.exists():
        raise FileNotFoundError(f"Source path not found: {src_raw}")
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(src_path), str(dst_path))
    return {
        "moved": True,
        "sourcePath": str(src_path.relative_to(src_root)).replace("\\", "/"),
        "destinationPath": str(dst_path.relative_to(dst_root)).replace("\\", "/"),
    }


def _handle_fs_delete(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    raw_path = args["path"]
    target, matched_root = _resolve_in_allowed_roots(raw_path, config, allow_root_itself=False)
    if not target.exists():
        raise FileNotFoundError(f"Path not found: {raw_path}")
    if target.is_dir():
        shutil.rmtree(target)
    else:
        target.unlink()
    return {
        "path": str(target.relative_to(matched_root)).replace("\\", "/"),
        "deleted": True,
    }


def _handle_process_list(args: dict[str, Any], _cfg: ServerConfig) -> list[dict[str, Any]]:
    return get_running_processes(int(args.get("limit", 15)))


def _handle_system_metrics(_args: dict[str, Any], _cfg: ServerConfig) -> dict[str, Any]:
    return get_system_metrics()


def _handle_service_list(_args: dict[str, Any], _cfg: ServerConfig) -> list[dict[str, Any]]:
    return db_manager.run_sql("SELECT * FROM services ORDER BY name")["rows"]


def _handle_service_registry_update(args: dict[str, Any], _cfg: ServerConfig) -> dict[str, Any]:
    svc_id = args["serviceId"]
    action = args["action"]
    new_status = "running" if action in ("start", "restart") else "stopped"
    db_manager.run_sql(
        "UPDATE services SET status = ?, updated_at = ? WHERE id = ?",
        [new_status, db_manager.utc_now(), svc_id],
    )
    rows = db_manager.run_sql("SELECT * FROM services WHERE id = ?", [svc_id])["rows"]
    return {
        "recordOnly": True,
        "registryOnly": True,
        "note": "Updated SQLite service registry metadata only (does not control host OS services).",
        "service": rows[0] if rows else None,
    }


def _handle_terminal_run(args: dict[str, Any], config: ServerConfig) -> dict[str, Any]:
    if not config.enable_terminal:
        raise PolicyDeniedError(
            "Terminal execution is disabled by default (set MCP_ENABLE_TERMINAL=true in local/non-public mode to enable).",
            code="TERMINAL_DISABLED_BY_DEFAULT",
        )

    command = args["command"].strip()
    if _SHELL_META_RE.search(command):
        raise PolicyDeniedError(
            "Shell control operators (;, &, |, `, $, <, >) are forbidden; shell=True is never used.",
            code="SHELL_OPERATORS_BLOCKED",
        )
    validate_local_command(command)

    try:
        argv = shlex.split(command)
    except ValueError as exc:
        raise SchemaValidationError(f"Malformed command quoting: {exc}", "command") from exc

    if not argv:
        raise SchemaValidationError("Empty command is not allowed.", "command")

    binary = Path(argv[0]).name
    if binary in config.command_allowlist:
        enforce_arg_policy(binary, argv, config)
    if binary not in config.command_allowlist:
        approval_id = str(args.get("approvalId", "") or "").strip()
        if not approval_id:
            approval = db_manager.create_approval_request(
                domain="device",
                action="terminal_run",
                summary=f"Run non-allowlisted command '{binary}'",
                payload={"argv": argv},
                risk_level="destructive",
            )
            raise ApprovalRequiredError(
                approval,
                f"Command '{binary}' is not on the allowlist. Approval '{approval['id']}' created and required before execution.",
            )

        consumed = db_manager.verify_and_consume_approval(
            approval_id,
            expected_domain="device",
            expected_action="terminal_run",
        )
        approved_payload = json.loads(consumed["payload_json"])
        if approved_payload.get("argv") != argv:
            raise PolicyDeniedError(
                "Approved payload does not match requested command arguments.",
                code="APPROVAL_PAYLOAD_MISMATCH",
            )

    timeout_sec = min(int(args.get("timeoutSec", config.terminal_timeout_sec)), config.terminal_timeout_sec)
    completed = subprocess.run(
        argv,
        shell=False,
        cwd=str(config.allowed_roots[0]),
        capture_output=True,
        text=True,
        timeout=timeout_sec,
        env=_scrubbed_env(),
    )
    return {
        "command": binary,
        "argv": argv,
        "shellUsed": False,
        "exitCode": completed.returncode,
        "stdout": completed.stdout[-12000:],
        "stderr": completed.stderr[-6000:],
    }


def _handle_legacy_terminal_blocked(_args: dict[str, Any], _cfg: ServerConfig) -> Any:
    raise PolicyDeniedError(
        "Legacy 'terminal_execute' is disabled in cloud/public builds; use 'device_terminal_run' with explicit allowlist & MCP_ENABLE_TERMINAL=true.",
        code="TERMINAL_DISABLED",
    )


def _handle_legacy_db_query_blocked(_args: dict[str, Any], _cfg: ServerConfig) -> Any:
    raise PolicyDeniedError(
        "Raw 'db_query' is disabled in cloud/public builds; use 'db_preview_table'.",
        code="RAW_SQL_DISABLED",
    )


def get_tools(config: ServerConfig) -> list[ToolSpec]:
    if not config.enable_m2 or config.build_mode == "public":
        return []

    path_schema = {"type": "string", "minLength": 1, "maxLength": 400}
    return [
        ToolSpec(
            name="device_fs_list",
            description="List files and directories strictly inside configured allowed filesystem roots.",
            risk_level="read",
            module="m2",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {"path": {"type": "string", "default": "", "maxLength": 400}},
            },
            handler=_handle_fs_list,
        ),
        ToolSpec(
            name="device_fs_read",
            description="Read UTF-8 file contents strictly inside configured allowed filesystem roots.",
            risk_level="read",
            module="m2",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {"path": path_schema},
                "required": ["path"],
            },
            handler=_handle_fs_read,
        ),
        ToolSpec(
            name="device_fs_write",
            description="Write or overwrite a file strictly inside configured allowed filesystem roots.",
            risk_level="write",
            module="m2",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "path": path_schema,
                    "content": {"type": "string", "maxLength": 400_000},
                },
                "required": ["path", "content"],
            },
            handler=_handle_fs_write,
        ),
        ToolSpec(
            name="device_fs_move",
            description="Move or rename a file/directory within configured allowed filesystem roots.",
            risk_level="write",
            module="m2",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "sourcePath": path_schema,
                    "destinationPath": path_schema,
                },
                "required": ["sourcePath", "destinationPath"],
            },
            handler=_handle_fs_move,
        ),
        ToolSpec(
            name="device_fs_delete",
            description="Delete a file or subdirectory inside configured allowed filesystem roots.",
            risk_level="destructive",
            module="m2",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {"path": path_schema},
                "required": ["path"],
            },
            handler=_handle_fs_delete,
        ),
        ToolSpec(
            name="device_process_list",
            description="Inspect top running OS processes with PID, state, and memory consumption.",
            risk_level="read",
            module="m2",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {"limit": {"type": "integer", "default": 15, "minimum": 1, "maximum": 50}},
            },
            handler=_handle_process_list,
        ),
        ToolSpec(
            name="device_system_metrics",
            description="Read live CPU, memory, disk, OS, Python, and uptime telemetry.",
            risk_level="read",
            module="m2",
            input_schema={"type": "object", "additionalProperties": False, "properties": {}},
            handler=_handle_system_metrics,
        ),
        ToolSpec(
            name="device_terminal_run",
            description="Run an allowlisted non-shell command (OFF by default, shell=False, timeout, approval required for non-allowlisted).",
            risk_level="destructive",
            module="m2",
            rate_limit_per_min=20,
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "command": {"type": "string", "minLength": 1, "maxLength": 300},
                    "timeoutSec": {"type": "integer", "default": 10, "minimum": 1, "maximum": 60},
                    "approvalId": {"type": "string", "default": "", "maxLength": 40},
                },
                "required": ["command"],
            },
            handler=_handle_terminal_run,
        ),
        ToolSpec(
            name="service_registry_list",
            description="List SQLite service registry metadata rows (database records only).",
            risk_level="read",
            module="m2",
            input_schema={"type": "object", "additionalProperties": False, "properties": {}},
            handler=_handle_service_list,
        ),
        ToolSpec(
            name="service_registry_update",
            description="Update a service status row in the SQLite registry database only (does not control host OS services).",
            risk_level="write",
            module="m2",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "serviceId": {"type": "string", "minLength": 1, "maxLength": 80, "pattern": r"^[a-zA-Z0-9_-]+$"},
                    "action": {"type": "string", "enum": ["start", "stop", "restart"]},
                },
                "required": ["serviceId", "action"],
            },
            handler=_handle_service_registry_update,
        ),
        # Compatibility aliases for existing Express control dashboard
        ToolSpec(
            name="fs_list_dir",
            description="Alias for device_fs_list inside allowed roots.",
            risk_level="read",
            module="m2",
            input_schema={"type": "object", "properties": {"path": {"type": "string", "default": ""}}},
            handler=_handle_fs_list,
        ),
        ToolSpec(
            name="fs_read_file",
            description="Alias for device_fs_read inside allowed roots.",
            risk_level="read",
            module="m2",
            input_schema={"type": "object", "properties": {"path": path_schema}, "required": ["path"]},
            handler=_handle_fs_read,
        ),
        ToolSpec(
            name="fs_write_file",
            description="Alias for device_fs_write inside allowed roots.",
            risk_level="write",
            module="m2",
            input_schema={
                "type": "object",
                "properties": {"path": path_schema, "content": {"type": "string"}},
                "required": ["path", "content"],
            },
            handler=_handle_fs_write,
        ),
        ToolSpec(
            name="fs_delete_path",
            description="Alias for device_fs_delete inside allowed roots.",
            risk_level="destructive",
            module="m2",
            input_schema={"type": "object", "properties": {"path": path_schema}, "required": ["path"]},
            handler=_handle_fs_delete,
        ),
        ToolSpec(
            name="system_metrics",
            description="Alias for device_system_metrics.",
            risk_level="read",
            module="m2",
            input_schema={"type": "object", "properties": {}},
            handler=_handle_system_metrics,
        ),
        ToolSpec(
            name="system_processes",
            description="Alias for device_process_list.",
            risk_level="read",
            module="m2",
            input_schema={"type": "object", "properties": {"limit": {"type": "integer", "default": 12}}},
            handler=_handle_process_list,
        ),
        ToolSpec(
            name="service_list",
            description="Alias for service_registry_list.",
            risk_level="read",
            module="m2",
            input_schema={"type": "object", "properties": {}},
            handler=_handle_service_list,
        ),
    ]
