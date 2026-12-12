"""
MCP Core - System Telemetry, Filesystem, and Local-Only Terminal Bridge
"""

from __future__ import annotations
import os
import platform
import re
import shlex
import shutil
import subprocess
from pathlib import Path
from typing import Any

DANGEROUS_COMMAND_PATTERNS = [
    re.compile(r"\brm\s+-[a-z]*r[a-z]*f[a-z]*\b", re.IGNORECASE),
    re.compile(r"\brm\s+-[a-z]*f[a-z]*r[a-z]*\b", re.IGNORECASE),
    re.compile(r"\brm\s+.*--recursive\b", re.IGNORECASE),
    re.compile(r"\bmkfs\b", re.IGNORECASE),
    re.compile(r"\bdd\s+if=", re.IGNORECASE),
    re.compile(r":\(\)\{\s*:\|\:&\s*\};:"),
    re.compile(r"\b(shutdown|reboot|halt|poweroff)\b", re.IGNORECASE),
]


def is_local_exec_enabled() -> bool:
    return (
        os.environ.get("MCP_BUILD_MODE", "cloud").strip().lower() == "local"
        and os.environ.get("MCP_ENABLE_LOCAL_EXEC", "false").strip().lower() == "true"
    )


def validate_local_command(command: str) -> None:
    clean = command.strip()
    if not clean:
        raise PermissionError("Empty command is blocked.")
    for pattern in DANGEROUS_COMMAND_PATTERNS:
        if pattern.search(clean):
            raise PermissionError(f"Blocked dangerous command: {clean}")


def get_workspace_root() -> Path:
    env_root = os.environ.get("MCP_WORKSPACE_ROOT")
    if env_root:
        return Path(env_root).resolve()
    return Path(__file__).resolve().parent.parent


def resolve_safe_path(relative_path: str) -> Path:
    root = get_workspace_root()
    cleaned = relative_path.strip().lstrip("/")
    target = (root / cleaned).resolve()
    if target != root and root not in target.parents:
        raise PermissionError(f"Path escapes workspace root: {relative_path}")
    return target


def get_system_metrics() -> dict[str, Any]:
    root = get_workspace_root()
    disk = shutil.disk_usage(root)

    mem_total_kb = 0
    mem_avail_kb = 0
    try:
        with open("/proc/meminfo", "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("MemTotal:"):
                    mem_total_kb = int(line.split()[1])
                elif line.startswith("MemAvailable:"):
                    mem_avail_kb = int(line.split()[1])
    except OSError:
        pass

    uptime_seconds = 0.0
    try:
        with open("/proc/uptime", "r", encoding="utf-8") as f:
            uptime_seconds = float(f.read().split()[0])
    except OSError:
        pass

    load_avg = [0.0, 0.0, 0.0]
    try:
        load_avg = list(os.getloadavg())
    except (OSError, AttributeError):
        pass

    mem_total_mb = round(mem_total_kb / 1024, 1) if mem_total_kb else 0
    mem_used_mb = round((mem_total_kb - mem_avail_kb) / 1024, 1) if mem_total_kb else 0
    mem_percent = round((mem_used_mb / mem_total_mb) * 100, 1) if mem_total_mb else 0

    return {
        "hostname": platform.node(),
        "os": platform.system(),
        "release": platform.release(),
        "arch": platform.machine(),
        "pythonVersion": platform.python_version(),
        "cpuCores": os.cpu_count() or 1,
        "loadAvg": [round(x, 2) for x in load_avg],
        "memory": {
            "totalMb": mem_total_mb,
            "usedMb": mem_used_mb,
            "percent": mem_percent,
        },
        "disk": {
            "totalGb": round(disk.total / (1024 ** 3), 2),
            "usedGb": round(disk.used / (1024 ** 3), 2),
            "freeGb": round(disk.free / (1024 ** 3), 2),
            "percent": round((disk.used / disk.total) * 100, 1) if disk.total else 0,
        },
        "uptimeSeconds": int(uptime_seconds),
        "workspaceRoot": str(root),
    }


def list_directory(relative_path: str = "") -> list[dict[str, Any]]:
    target = resolve_safe_path(relative_path)
    if not target.is_dir():
        raise NotADirectoryError(f"Not a directory: {relative_path}")

    root = get_workspace_root()
    ignore = {"node_modules", ".git", "__pycache__", ".playwright-cli", "dist", ".aistudio"}
    items: list[dict[str, Any]] = []

    for entry in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
        if entry.name in ignore:
            continue
        stat = entry.stat()
        rel = str(entry.relative_to(root)).replace("\\", "/")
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


def read_file_content(relative_path: str) -> dict[str, Any]:
    target = resolve_safe_path(relative_path)
    if not target.is_file():
        raise FileNotFoundError(f"File not found: {relative_path}")
    size = target.stat().st_size
    if size > 512 * 1024:
        raise ValueError("File exceeds 512KB preview limit")
    content = target.read_text(encoding="utf-8", errors="replace")
    return {
        "path": relative_path,
        "size": size,
        "content": content,
    }


def write_file_content(relative_path: str, content: str) -> dict[str, Any]:
    target = resolve_safe_path(relative_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    return {
        "path": relative_path,
        "size": len(content.encode("utf-8")),
        "saved": True,
    }


def delete_path(relative_path: str) -> dict[str, Any]:
    target = resolve_safe_path(relative_path)
    root = get_workspace_root()
    if target == root:
        raise PermissionError("Cannot delete workspace root")
    if target.is_dir():
        shutil.rmtree(target)
    elif target.exists():
        target.unlink()
    else:
        raise FileNotFoundError(f"Path not found: {relative_path}")
    return {"path": relative_path, "deleted": True}


def execute_terminal(command: str, timeout_sec: int = 15) -> dict[str, Any]:
    if not is_local_exec_enabled():
        raise PermissionError("Shell execution is disabled in cloud/public builds; requires local-only mode.")
    validate_local_command(command)

    argv = shlex.split(command)
    if not argv:
        raise PermissionError("Empty command is blocked.")

    root = get_workspace_root()
    completed = subprocess.run(
        argv,
        shell=False,
        cwd=str(root),
        capture_output=True,
        text=True,
        timeout=timeout_sec,
        env={**os.environ, "PYTHONIOENCODING": "utf-8"},
    )
    return {
        "command": argv[0],
        "argv": argv,
        "exitCode": completed.returncode,
        "stdout": completed.stdout[-12000:],
        "stderr": completed.stderr[-6000:],
    }


def get_running_processes(limit: int = 15) -> list[dict[str, Any]]:
    processes: list[dict[str, Any]] = []
    proc_dir = Path("/proc")
    if not proc_dir.is_dir():
        return processes

    for entry in proc_dir.iterdir():
        if not entry.name.isdigit():
            continue
        pid = int(entry.name)
        try:
            name = (entry / "comm").read_text(encoding="utf-8", errors="ignore").strip()
            rss_kb = 0
            state = "unknown"
            status_text = (entry / "status").read_text(encoding="utf-8", errors="ignore")
            for line in status_text.splitlines():
                if line.startswith("State:"):
                    state = line.split(":", 1)[1].strip()
                elif line.startswith("VmRSS:"):
                    parts = line.split()
                    if len(parts) >= 2 and parts[1].isdigit():
                        rss_kb = int(parts[1])
            processes.append(
                {
                    "pid": pid,
                    "name": name or f"pid-{pid}",
                    "state": state,
                    "memoryMb": round(rss_kb / 1024, 1),
                }
            )
        except OSError:
            continue

    processes.sort(key=lambda p: p["memoryMb"], reverse=True)
    return processes[: max(1, min(limit, 50))]
