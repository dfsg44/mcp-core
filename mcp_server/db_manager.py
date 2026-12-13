"""
MCP Core - SQLite Database & Account Vault Manager
Manages operator accounts (defaulting to read-only capabilities unless explicitly approved),
service registry metadata, structured audit logs, safe table previews, and JARVIS memory.
"""

from __future__ import annotations
import json
import os
import sqlite3
import sys
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

READ_ONLY_CAPABILITIES = [
    "files_read",
    "db_read",
    "logs_audit",
    "computer_telemetry",
]

PRIVILEGED_CAPABILITIES = [
    "files_write",
    "terminal_exec",
    "db_write",
    "services_admin",
]

ALL_CAPABILITIES = READ_ONLY_CAPABILITIES + PRIVILEGED_CAPABILITIES


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_db_path() -> Path:
    env_path = os.environ.get("MCP_DB_PATH")
    if env_path:
        p = Path(env_path)
    else:
        p = Path(__file__).resolve().parent.parent / "data" / "mcp_system.db"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


@contextmanager
def get_connection() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(str(get_db_path()), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
    finally:
        conn.close()


def _normalize_capabilities(raw_caps: list[str] | None, approval_status: str) -> tuple[list[str], str]:
    valid_set = set(ALL_CAPABILITIES)
    cleaned = [c for c in (raw_caps or []) if c in valid_set]
    if approval_status != "approved":
        return list(READ_ONLY_CAPABILITIES), "read_only"
    merged = list(dict.fromkeys([*READ_ONLY_CAPABILITIES, *cleaned]))
    has_priv = any(c in PRIVILEGED_CAPABILITIES for c in merged)
    return merged, ("approved" if has_priv else "read_only")


def init_db() -> None:
    with get_connection() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS accounts (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                role TEXT NOT NULL DEFAULT 'read_only_operator',
                status TEXT NOT NULL DEFAULT 'active',
                approval_status TEXT NOT NULL DEFAULT 'read_only',
                capabilities_json TEXT NOT NULL,
                remember_session INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                last_active_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS services (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                display_name TEXT NOT NULL,
                command TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'running',
                port INTEGER,
                pid INTEGER,
                auto_restart INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                level TEXT NOT NULL,
                source TEXT NOT NULL,
                account_email TEXT NOT NULL,
                action TEXT NOT NULL,
                detail TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS local_knowledge (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                key TEXT NOT NULL UNIQUE,
                category TEXT NOT NULL,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS jarvis_memory (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_email TEXT NOT NULL,
                kind TEXT NOT NULL DEFAULT 'fact',
                memory_key TEXT NOT NULL,
                memory_value TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS jarvis_directives (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                prompt TEXT NOT NULL,
                schedule_label TEXT NOT NULL,
                last_run_at TEXT,
                last_status TEXT
            );

            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                project TEXT NOT NULL DEFAULT 'general',
                mission_id TEXT,
                priority TEXT NOT NULL DEFAULT 'normal',
                status TEXT NOT NULL DEFAULT 'todo',
                outcome_note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                completed_at TEXT
            );

            CREATE TABLE IF NOT EXISTS approvals (
                id TEXT PRIMARY KEY,
                domain TEXT NOT NULL,
                action TEXT NOT NULL,
                summary TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                risk_level TEXT NOT NULL DEFAULT 'write',
                status TEXT NOT NULL DEFAULT 'pending',
                requested_by TEXT NOT NULL DEFAULT 'mcp-client',
                decided_by TEXT,
                decision_note TEXT,
                created_at TEXT NOT NULL,
                decided_at TEXT
            );

            CREATE TABLE IF NOT EXISTS session_checkpoints (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                title TEXT NOT NULL,
                summary TEXT NOT NULL,
                next_step TEXT NOT NULL,
                state_json TEXT NOT NULL DEFAULT '{}',
                status TEXT NOT NULL DEFAULT 'pending',
                created_at TEXT NOT NULL,
                acked_at TEXT
            );

            CREATE TABLE IF NOT EXISTS lessons (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category TEXT NOT NULL DEFAULT 'engineering',
                title TEXT NOT NULL,
                lesson TEXT NOT NULL,
                context_tag TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS business_drafts (
                id TEXT PRIMARY KEY,
                domain TEXT NOT NULL,
                title TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'draft',
                approval_id TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )

        # Schema migration for existing DBs created before approval_status existed
        acc_cols = {r["name"] for r in conn.execute('PRAGMA table_info("accounts")').fetchall()}
        if "approval_status" not in acc_cols:
            conn.execute("ALTER TABLE accounts ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'read_only'")
            # Reset legacy auto-granted accounts back to strict read-only default
            conn.execute(
                "UPDATE accounts SET role = 'read_only_operator', approval_status = 'read_only', capabilities_json = ?",
                (json.dumps(READ_ONLY_CAPABILITIES),),
            )

        # Seed default read-only operator account if empty
        row = conn.execute("SELECT COUNT(*) AS cnt FROM accounts").fetchone()
        if row and row["cnt"] == 0:
            now = utc_now()
            conn.execute(
                """
                INSERT INTO accounts (id, name, email, role, status, approval_status, capabilities_json, remember_session, created_at, last_active_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "acc_primary_admin",
                    "المشغّل الافتراضي",
                    "admin@mcp-core.local",
                    "read_only_operator",
                    "active",
                    "read_only",
                    json.dumps(READ_ONLY_CAPABILITIES),
                    1,
                    now,
                    now,
                ),
            )

        svc_row = conn.execute("SELECT COUNT(*) AS cnt FROM services").fetchone()
        if svc_row and svc_row["cnt"] == 0:
            now = utc_now()
            default_services = [
                ("python-mcp-stdio", "python-mcp-stdio", "خادم Python MCP (Stdio / JSON-RPC)", "python3 mcp_server/server.py", "running", None, 4120, 1, now),
                ("python-mcp-cloud-sse", "python-mcp-cloud-sse", "بوابة السحابة SSE / HTTP", "python3 mcp_server/server.py --transport http --port 8765", "running", 8765, 4128, 1, now),
                ("sqlite-local-engine", "sqlite-local-engine", "محرك قواعد البيانات SQLite", "sqlite3 data/mcp_system.db", "running", None, 4135, 1, now),
                ("ai-brain-orchestrator", "ai-brain-orchestrator", "منسق جارفِس الذكي (JARVIS Core)", "node server.ts --ai-router", "running", 3000, os.getpid(), 1, now),
                ("cloud-sync-daemon", "cloud-sync-daemon", "مراقب المزامنة السحابية", "python3 mcp_server/server.py --watch", "stopped", 8790, None, 0, now),
            ]
            conn.executemany(
                """
                INSERT INTO services (id, name, display_name, command, status, port, pid, auto_restart, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                default_services,
            )

        log_row = conn.execute("SELECT COUNT(*) AS cnt FROM audit_logs").fetchone()
        if log_row and log_row["cnt"] == 0:
            now = utc_now()
            seed_logs = [
                (now, "INFO", "mcp-server", "admin@mcp-core.local", "SERVER_INIT", "تم تهيئة خادم Python MCP مع تفعيل الحماية السحابية"),
                (now, "INFO", "account-vault", "admin@mcp-core.local", "ACCOUNT_READONLY", "الحساب الافتراضي admin@mcp-core.local يعمل بصلاحيات القراءة فقط"),
                (now, "INFO", "cloud-gateway", "admin@mcp-core.local", "CLOUD_AUTH_ACTIVE", "بوابة السحابة تتطلب مصادقة Bearer Token عبر /mcp و /sse"),
            ]
            conn.executemany(
                """
                INSERT INTO audit_logs (timestamp, level, source, account_email, action, detail)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                seed_logs,
            )

        kv_row = conn.execute("SELECT COUNT(*) AS cnt FROM local_knowledge").fetchone()
        if kv_row and kv_row["cnt"] == 0:
            now = utc_now()
            seed_kv = [
                ("mcp_protocol_version", "system", "2025-03-26 (JSON-RPC 2.0 + Bearer Auth SSE/HTTP)", now),
                ("workspace_policy", "security", "read_only_default_with_explicit_approval", now),
                ("cloud_deployment_mode", "cloud", "cloud_safe_no_shell_no_raw_sql", now),
            ]
            conn.executemany(
                """
                INSERT INTO local_knowledge (key, category, value, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                seed_kv,
            )

        dir_row = conn.execute("SELECT COUNT(*) AS cnt FROM jarvis_directives").fetchone()
        if dir_row and dir_row["cnt"] == 0:
            directives = [
                (
                    "dir_full_diag",
                    "تشخيص جارفِس الشامل للنظام",
                    "نفّذ تشخيصاً شاملاً لجهاز الحاسوب باستخدام jarvis_diagnostic واستعرض حالة العمليات وسجل الخدمات وقدم تقريراً تنفيذياً مختصراً.",
                    "فحص فوري عند الطلب",
                ),
                (
                    "dir_cloud_audit",
                    "تدقيق بوابة السحابة والملفات",
                    "افحص ملفات مجلد mcp_server وتأكد من جاهزية ملفات التثبيت السحابي Dockerfile و cloud-install.sh وراجع حالة سجل الخدمات.",
                    "مراجعة سحابية",
                ),
                (
                    "dir_db_integrity",
                    "فحص قاعدة البيانات والسجلات",
                    "افحص جميع جداول قاعدة البيانات SQLite وآخر 10 سجلات تدقيق ونبّهني إذا وجدت أي أخطاء أو تنبيهات أمنية.",
                    "مراقبة مستمرة",
                ),
            ]
            conn.executemany(
                """
                INSERT INTO jarvis_directives (id, title, prompt, schedule_label)
                VALUES (?, ?, ?, ?)
                """,
                directives,
            )
        conn.commit()


def list_tables() -> list[dict[str, Any]]:
    init_db()
    with get_connection() as conn:
        tables = conn.execute(
            "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).fetchall()
        result: list[dict[str, Any]] = []
        for t in tables:
            tname = t["name"]
            cols = conn.execute(f'PRAGMA table_info("{tname}")').fetchall()
            cnt = conn.execute(f'SELECT COUNT(*) AS c FROM "{tname}"').fetchone()["c"]
            result.append(
                {
                    "name": tname,
                    "type": t["type"],
                    "rowCount": cnt,
                    "columns": [
                        {
                            "name": c["name"],
                            "type": c["type"],
                            "notnull": bool(c["notnull"]),
                            "pk": bool(c["pk"]),
                        }
                        for c in cols
                    ],
                }
            )
        return result


def preview_table(table_name: str, limit: int = 50) -> dict[str, Any]:
    init_db()
    clean_name = table_name.strip()
    safe_limit = max(1, min(int(limit), 200))
    with get_connection() as conn:
        valid_tables = {
            r["name"]
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'"
            ).fetchall()
        }
        if clean_name not in valid_tables:
            raise ValueError(f"Unknown or disallowed table: {clean_name}")
        cursor = conn.execute(f'SELECT * FROM "{clean_name}" LIMIT ?', (safe_limit,))
        columns = [desc[0] for desc in (cursor.description or [])]
        rows = [dict(r) for r in cursor.fetchall()]
        return {
            "kind": "query",
            "table": clean_name,
            "columns": columns,
            "rows": rows,
            "rowCount": len(rows),
        }


def run_sql(sql: str, params: list[Any] | None = None) -> dict[str, Any]:
    init_db()
    clean_sql = sql.strip()
    if not clean_sql:
        raise ValueError("Empty SQL statement")

    with get_connection() as conn:
        cursor = conn.cursor()
        if params:
            cursor.execute(clean_sql, params)
        else:
            cursor.execute(clean_sql)

        if cursor.description is not None:
            columns = [desc[0] for desc in cursor.description]
            rows = [dict(r) for r in cursor.fetchall()]
            return {
                "kind": "query",
                "columns": columns,
                "rows": rows,
                "rowCount": len(rows),
            }
        else:
            conn.commit()
            return {
                "kind": "execute",
                "changes": cursor.rowcount,
                "lastRowId": cursor.lastrowid,
                "columns": [],
                "rows": [],
            }


def _format_account(row: sqlite3.Row) -> dict[str, Any]:
    raw_caps = json.loads(row["capabilities_json"])
    raw_status = row["approval_status"] if "approval_status" in row.keys() else "read_only"
    caps, approval_status = _normalize_capabilities(raw_caps, raw_status)
    return {
        "id": row["id"],
        "name": row["name"],
        "email": row["email"],
        "role": row["role"],
        "status": "active",
        "approvalStatus": approval_status,
        "capabilities": caps,
        "rememberSession": True,
        "createdAt": row["created_at"],
        "lastActiveAt": row["last_active_at"],
    }


def open_or_activate_account(name: str, email: str, role: str = "read_only_operator") -> dict[str, Any]:
    init_db()
    clean_email = email.strip().lower()
    if not clean_email or "@" not in clean_email:
        raise ValueError("Invalid email address")
    clean_name = name.strip() or clean_email.split("@")[0]
    now = utc_now()

    with get_connection() as conn:
        existing = conn.execute("SELECT * FROM accounts WHERE email = ?", (clean_email,)).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE accounts
                SET name = ?, status = 'active', remember_session = 1, last_active_at = ?
                WHERE email = ?
                """,
                (clean_name, now, clean_email),
            )
            action_detail = f"تم تنشيط الحساب {clean_name} ({clean_email}) بصلاحياته المعتمدة الحالية"
        else:
            acc_id = f"acc_{abs(hash(clean_email)) % 10000000}"
            conn.execute(
                """
                INSERT INTO accounts (id, name, email, role, status, approval_status, capabilities_json, remember_session, created_at, last_active_at)
                VALUES (?, ?, ?, ?, 'active', 'read_only', ?, 1, ?, ?)
                """,
                (acc_id, clean_name, clean_email, role or "read_only_operator", json.dumps(READ_ONLY_CAPABILITIES), now, now),
            )
            action_detail = f"تم فتح الحساب {clean_name} ({clean_email}) بصلاحيات القراءة فقط الافتراضية"

        conn.execute(
            """
            INSERT INTO audit_logs (timestamp, level, source, account_email, action, detail)
            VALUES (?, 'INFO', 'account-vault', ?, 'ACCOUNT_OPENED', ?)
            """,
            (now, clean_email, action_detail),
        )
        conn.commit()

        row = conn.execute("SELECT * FROM accounts WHERE email = ?", (clean_email,)).fetchone()
        return _format_account(row)


def get_account(email: str) -> dict[str, Any] | None:
    init_db()
    clean_email = email.strip().lower()
    if not clean_email:
        return None
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM accounts WHERE email = ?", (clean_email,)).fetchone()
        return _format_account(row) if row else None


def approve_account_capabilities(email: str, requested_capabilities: list[str], approved_by: str = "operator-approval") -> dict[str, Any]:
    init_db()
    clean_email = email.strip().lower()
    if not clean_email:
        raise ValueError("Account email is required")
    valid = [c for c in requested_capabilities if c in ALL_CAPABILITIES]
    merged = list(dict.fromkeys([*READ_ONLY_CAPABILITIES, *valid]))
    has_priv = any(c in PRIVILEGED_CAPABILITIES for c in merged)
    approval_status = "approved" if has_priv else "read_only"
    role = "approved_operator" if has_priv else "read_only_operator"
    now = utc_now()

    with get_connection() as conn:
        existing = conn.execute("SELECT * FROM accounts WHERE email = ?", (clean_email,)).fetchone()
        if not existing:
            raise ValueError(f"Account not found: {clean_email}")
        conn.execute(
            """
            UPDATE accounts
            SET role = ?, approval_status = ?, capabilities_json = ?, last_active_at = ?
            WHERE email = ?
            """,
            (role, approval_status, json.dumps(merged), now, clean_email),
        )
        conn.execute(
            """
            INSERT INTO audit_logs (timestamp, level, source, account_email, action, detail)
            VALUES (?, 'WARN', 'account-vault', ?, 'CAPABILITIES_APPROVED', ?)
            """,
            (now, clean_email, f"اعتماد صلاحيات صريح للحساب {clean_email} بواسطة {approved_by}: {', '.join(merged)}"),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM accounts WHERE email = ?", (clean_email,)).fetchone()
        return _format_account(row)


def revoke_account_capabilities(email: str) -> dict[str, Any]:
    init_db()
    clean_email = email.strip().lower()
    now = utc_now()
    with get_connection() as conn:
        existing = conn.execute("SELECT * FROM accounts WHERE email = ?", (clean_email,)).fetchone()
        if not existing:
            raise ValueError(f"Account not found: {clean_email}")
        conn.execute(
            """
            UPDATE accounts
            SET role = 'read_only_operator', approval_status = 'read_only', capabilities_json = ?, last_active_at = ?
            WHERE email = ?
            """,
            (json.dumps(READ_ONLY_CAPABILITIES), now, clean_email),
        )
        conn.execute(
            """
            INSERT INTO audit_logs (timestamp, level, source, account_email, action, detail)
            VALUES (?, 'INFO', 'account-vault', ?, 'CAPABILITIES_REVOKED', ?)
            """,
            (now, clean_email, f"إرجاع الحساب {clean_email} إلى وضع القراءة فقط"),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM accounts WHERE email = ?", (clean_email,)).fetchone()
        return _format_account(row)


def list_accounts() -> list[dict[str, Any]]:
    init_db()
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM accounts ORDER BY last_active_at DESC").fetchall()
        return [_format_account(r) for r in rows]


def add_log(level: str, source: str, account_email: str, action: str, detail: str) -> None:
    init_db()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO audit_logs (timestamp, level, source, account_email, action, detail)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (utc_now(), level.upper(), source, account_email, action, detail),
        )
        conn.commit()


def save_memory(account_email: str, memory_key: str, memory_value: str, kind: str = "fact") -> dict[str, Any]:
    init_db()
    clean_email = account_email.strip().lower() or "admin@mcp-core.local"
    now = utc_now()
    with get_connection() as conn:
        if kind == "fact":
            existing = conn.execute(
                "SELECT id FROM jarvis_memory WHERE account_email = ? AND kind = 'fact' AND memory_key = ?",
                (clean_email, memory_key),
            ).fetchone()
            if existing:
                conn.execute(
                    "UPDATE jarvis_memory SET memory_value = ?, created_at = ? WHERE id = ?",
                    (memory_value, now, existing["id"]),
                )
                conn.commit()
                return {"id": existing["id"], "key": memory_key, "value": memory_value, "updated": True}

        cur = conn.execute(
            """
            INSERT INTO jarvis_memory (account_email, kind, memory_key, memory_value, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (clean_email, kind, memory_key, memory_value, now),
        )
        conn.commit()
        return {"id": cur.lastrowid, "key": memory_key, "value": memory_value, "saved": True}


def get_memories(
    account_email: str,
    kind: str = "fact",
    limit: int = 20,
    key_prefix: str = "",
) -> list[dict[str, Any]]:
    init_db()
    clean_email = account_email.strip().lower() or "admin@mcp-core.local"
    safe_limit = max(1, min(int(limit), 200))
    prefix = key_prefix.strip()
    with get_connection() as conn:
        if prefix:
            rows = conn.execute(
                """
                SELECT id, account_email, kind, memory_key, memory_value, created_at
                FROM jarvis_memory
                WHERE account_email = ? AND kind = ? AND memory_key LIKE ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (clean_email, kind, f"{prefix}%", safe_limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT id, account_email, kind, memory_key, memory_value, created_at
                FROM jarvis_memory
                WHERE account_email = ? AND kind = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (clean_email, kind, safe_limit),
            ).fetchall()
        return [dict(r) for r in rows]


def delete_memory(account_email: str, memory_key: str) -> dict[str, Any]:
    init_db()
    clean_email = account_email.strip().lower() or "admin@mcp-core.local"
    clean_key = memory_key.strip()
    if not clean_key:
        raise ValueError("memory_key is required")
    with get_connection() as conn:
        cur = conn.execute(
            "DELETE FROM jarvis_memory WHERE account_email = ? AND memory_key = ?",
            (clean_email, clean_key),
        )
        conn.commit()
        return {"accountEmail": clean_email, "key": clean_key, "deletedCount": cur.rowcount}


def add_task(
    title: str,
    description: str = "",
    project: str = "general",
    priority: str = "normal",
    mission_id: str | None = None,
) -> dict[str, Any]:
    init_db()
    now = utc_now()
    with get_connection() as conn:
        cur = conn.execute(
            """
            INSERT INTO tasks (title, description, project, mission_id, priority, status, outcome_note, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'todo', '', ?, ?)
            """,
            (title.strip(), description.strip(), project.strip() or "general", mission_id, priority, now, now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (cur.lastrowid,)).fetchone()
        return dict(row)


def list_tasks(status: str = "", project: str = "", limit: int = 50) -> list[dict[str, Any]]:
    init_db()
    safe_limit = max(1, min(int(limit), 200))
    clauses: list[str] = []
    params: list[Any] = []
    if status.strip():
        clauses.append("status = ?")
        params.append(status.strip())
    if project.strip():
        clauses.append("project = ?")
        params.append(project.strip())
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(safe_limit)
    with get_connection() as conn:
        rows = conn.execute(
            f"SELECT * FROM tasks {where} ORDER BY id DESC LIMIT ?",
            params,
        ).fetchall()
        return [dict(r) for r in rows]


def complete_task(task_id: int, outcome_note: str = "") -> dict[str, Any]:
    init_db()
    now = utc_now()
    with get_connection() as conn:
        existing = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if not existing:
            raise ValueError(f"Task not found: {task_id}")
        conn.execute(
            """
            UPDATE tasks
            SET status = 'done', outcome_note = ?, updated_at = ?, completed_at = ?
            WHERE id = ?
            """,
            (outcome_note.strip(), now, now, task_id),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
        return dict(row)


def create_mission_tasks(
    mission_title: str,
    steps: list[str],
    project: str = "general",
    priority: str = "high",
) -> dict[str, Any]:
    init_db()
    import uuid
    mission_id = f"msn_{uuid.uuid4().hex[:10]}"
    created: list[dict[str, Any]] = []
    for idx, step in enumerate(steps, start=1):
        clean_step = step.strip()
        if not clean_step:
            continue
        created.append(
            add_task(
                title=f"[{mission_title.strip()}] Step {idx}: {clean_step}",
                description=f"Part of mission '{mission_title.strip()}'",
                project=project,
                priority=priority,
                mission_id=mission_id,
            )
        )
    return {"missionId": mission_id, "missionTitle": mission_title.strip(), "tasks": created}


def create_approval_request(
    domain: str,
    action: str,
    summary: str,
    payload: dict[str, Any] | None = None,
    risk_level: str = "write",
    requested_by: str = "mcp-client",
) -> dict[str, Any]:
    init_db()
    import uuid
    approval_id = f"apr_{uuid.uuid4().hex[:10]}"
    now = utc_now()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO approvals (id, domain, action, summary, payload_json, risk_level, status, requested_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
            """,
            (
                approval_id,
                domain.strip(),
                action.strip(),
                summary.strip(),
                json.dumps(payload or {}, ensure_ascii=False),
                risk_level,
                requested_by.strip() or "mcp-client",
                now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
        return dict(row)


def get_approval(approval_id: str) -> dict[str, Any] | None:
    init_db()
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id.strip(),)).fetchone()
        return dict(row) if row else None


def list_approvals(status: str = "", domain: str = "", limit: int = 50) -> list[dict[str, Any]]:
    init_db()
    safe_limit = max(1, min(int(limit), 200))
    clauses: list[str] = []
    params: list[Any] = []
    if status.strip():
        clauses.append("status = ?")
        params.append(status.strip())
    if domain.strip():
        clauses.append("domain = ?")
        params.append(domain.strip())
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(safe_limit)
    with get_connection() as conn:
        rows = conn.execute(f"SELECT * FROM approvals {where} ORDER BY created_at DESC LIMIT ?", params).fetchall()
        return [dict(r) for r in rows]


def decide_approval(approval_id: str, decision: str, decided_by: str = "operator", note: str = "") -> dict[str, Any]:
    init_db()
    if decision not in ("approved", "rejected", "consumed"):
        raise ValueError(f"Unsupported approval decision: {decision}")
    now = utc_now()
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id.strip(),)).fetchone()
        if not row:
            raise ValueError(f"Approval not found: {approval_id}")
        allowed_from = {"approved": ("pending",), "rejected": ("pending",), "consumed": ("approved",)}
        if row["status"] not in allowed_from[decision]:
            raise PermissionError(
                f"Invalid approval transition: {row['status']} -> {decision} (approvals are single-use and cannot be re-decided)."
            )
        conn.execute(
            """
            UPDATE approvals
            SET status = ?, decided_by = ?, decision_note = ?, decided_at = ?
            WHERE id = ?
            """,
            (decision, decided_by.strip() or "operator", note.strip(), now, approval_id.strip()),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id.strip(),)).fetchone()
        return dict(updated)


def verify_and_consume_approval(approval_id: str | None, expected_domain: str, expected_action: str | None = None) -> dict[str, Any]:
    if not approval_id or not approval_id.strip():
        raise PermissionError("Missing approvalId")
    row = get_approval(approval_id.strip())
    if not row:
        raise PermissionError(f"Approval ID not found: {approval_id}")
    if row["domain"] != expected_domain:
        raise PermissionError(f"Approval domain mismatch: expected {expected_domain}, got {row['domain']}")
    if expected_action and row["action"] != expected_action:
        raise PermissionError(f"Approval action mismatch: expected {expected_action}, got {row['action']}")
    if row["status"] != "approved":
        raise PermissionError(f"Approval '{approval_id}' is not approved (status={row['status']}).")
    return decide_approval(approval_id.strip(), "consumed", decided_by="execution-gate", note="Consumed on execution")


def save_checkpoint(
    session_id: str,
    title: str,
    summary: str,
    next_step: str,
    state: dict[str, Any] | None = None,
) -> dict[str, Any]:
    init_db()
    import uuid
    chk_id = f"chk_{uuid.uuid4().hex[:10]}"
    now = utc_now()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO session_checkpoints (id, session_id, title, summary, next_step, state_json, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
            """,
            (
                chk_id,
                session_id.strip() or "default",
                title.strip(),
                summary.strip(),
                next_step.strip(),
                json.dumps(state or {}, ensure_ascii=False),
                now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM session_checkpoints WHERE id = ?", (chk_id,)).fetchone()
        return dict(row)


def get_checkpoints(session_id: str = "", status: str = "", limit: int = 10) -> list[dict[str, Any]]:
    init_db()
    safe_limit = max(1, min(int(limit), 100))
    clauses: list[str] = []
    params: list[Any] = []
    if session_id.strip():
        clauses.append("session_id = ?")
        params.append(session_id.strip())
    if status.strip():
        clauses.append("status = ?")
        params.append(status.strip())
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(safe_limit)
    with get_connection() as conn:
        rows = conn.execute(
            f"SELECT * FROM session_checkpoints {where} ORDER BY created_at DESC LIMIT ?",
            params,
        ).fetchall()
        return [dict(r) for r in rows]


def ack_checkpoint(checkpoint_id: str) -> dict[str, Any]:
    init_db()
    now = utc_now()
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM session_checkpoints WHERE id = ?", (checkpoint_id.strip(),)).fetchone()
        if not row:
            raise ValueError(f"Checkpoint not found: {checkpoint_id}")
        conn.execute(
            "UPDATE session_checkpoints SET status = 'acked', acked_at = ? WHERE id = ?",
            (now, checkpoint_id.strip()),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM session_checkpoints WHERE id = ?", (checkpoint_id.strip(),)).fetchone()
        return dict(updated)


def add_lesson(title: str, lesson: str, category: str = "engineering", context_tag: str = "") -> dict[str, Any]:
    init_db()
    now = utc_now()
    with get_connection() as conn:
        cur = conn.execute(
            """
            INSERT INTO lessons (category, title, lesson, context_tag, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (category.strip() or "engineering", title.strip(), lesson.strip(), context_tag.strip(), now),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM lessons WHERE id = ?", (cur.lastrowid,)).fetchone()
        return dict(row)


def list_lessons(category: str = "", limit: int = 25) -> list[dict[str, Any]]:
    init_db()
    safe_limit = max(1, min(int(limit), 200))
    with get_connection() as conn:
        if category.strip():
            rows = conn.execute(
                "SELECT * FROM lessons WHERE category = ? ORDER BY id DESC LIMIT ?",
                (category.strip(), safe_limit),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM lessons ORDER BY id DESC LIMIT ?", (safe_limit,)).fetchall()
        return [dict(r) for r in rows]


def save_business_draft(
    domain: str,
    title: str,
    payload: dict[str, Any],
    status: str = "draft",
    approval_id: str | None = None,
) -> dict[str, Any]:
    init_db()
    import uuid
    draft_id = f"drf_{uuid.uuid4().hex[:10]}"
    now = utc_now()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO business_drafts (id, domain, title, payload_json, status, approval_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                draft_id,
                domain.strip(),
                title.strip(),
                json.dumps(payload, ensure_ascii=False),
                status,
                approval_id,
                now,
                now,
            ),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM business_drafts WHERE id = ?", (draft_id,)).fetchone()
        return dict(row)


def list_business_drafts(domain: str = "", limit: int = 30) -> list[dict[str, Any]]:
    init_db()
    safe_limit = max(1, min(int(limit), 200))
    with get_connection() as conn:
        if domain.strip():
            rows = conn.execute(
                "SELECT * FROM business_drafts WHERE domain = ? ORDER BY created_at DESC LIMIT ?",
                (domain.strip(), safe_limit),
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM business_drafts ORDER BY created_at DESC LIMIT ?", (safe_limit,)).fetchall()
        return [dict(r) for r in rows]


def get_business_draft(draft_id: str) -> dict[str, Any] | None:
    init_db()
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM business_drafts WHERE id = ?", (draft_id.strip(),)).fetchone()
        return dict(row) if row else None


def update_business_draft_status(draft_id: str, status: str, approval_id: str | None = None) -> dict[str, Any]:
    init_db()
    now = utc_now()
    with get_connection() as conn:
        if approval_id is not None:
            conn.execute(
                "UPDATE business_drafts SET status = ?, approval_id = ?, updated_at = ? WHERE id = ?",
                (status, approval_id, now, draft_id.strip()),
            )
        else:
            conn.execute(
                "UPDATE business_drafts SET status = ?, updated_at = ? WHERE id = ?",
                (status, now, draft_id.strip()),
            )
        conn.commit()
        row = conn.execute("SELECT * FROM business_drafts WHERE id = ?", (draft_id.strip(),)).fetchone()
        if not row:
            raise ValueError(f"Draft not found: {draft_id}")
        return dict(row)


def list_directives() -> list[dict[str, Any]]:
    init_db()
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM jarvis_directives ORDER BY id").fetchall()
        return [dict(r) for r in rows]


def mark_directive_run(directive_id: str, status: str = "ok") -> None:
    init_db()
    with get_connection() as conn:
        conn.execute(
            "UPDATE jarvis_directives SET last_run_at = ?, last_status = ? WHERE id = ?",
            (utc_now(), status, directive_id),
        )
        conn.commit()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Missing command"}))
        sys.exit(1)

    cmd = sys.argv[1]
    payload = json.loads(sys.stdin.read() or "{}")

    try:
        if cmd == "init":
            init_db()
            print(json.dumps({"ok": True, "dbPath": str(get_db_path())}))
        elif cmd == "tables":
            print(json.dumps({"ok": True, "tables": list_tables()}))
        elif cmd == "preview_table":
            res = preview_table(payload.get("table", ""), int(payload.get("limit", 50)))
            print(json.dumps({"ok": True, "result": res}, default=str))
        elif cmd == "sql":
            if os.environ.get("MCP_BUILD_MODE", "cloud").lower() != "local" or os.environ.get("MCP_ENABLE_LOCAL_EXEC", "false").lower() != "true":
                raise PermissionError("Raw SQL execution is disabled in cloud/public builds.")
            res = run_sql(payload.get("sql", ""), payload.get("params"))
            print(json.dumps({"ok": True, "result": res}, default=str))
        elif cmd == "open_account":
            acc = open_or_activate_account(
                payload.get("name", ""),
                payload.get("email", ""),
                payload.get("role", "read_only_operator"),
            )
            print(json.dumps({"ok": True, "account": acc}))
        elif cmd == "get_account":
            acc = get_account(payload.get("email", ""))
            print(json.dumps({"ok": True, "account": acc}))
        elif cmd == "approve_account":
            acc = approve_account_capabilities(
                payload.get("email", ""),
                payload.get("capabilities", []),
                payload.get("approvedBy", "operator-approval"),
            )
            print(json.dumps({"ok": True, "account": acc}))
        elif cmd == "revoke_account":
            acc = revoke_account_capabilities(payload.get("email", ""))
            print(json.dumps({"ok": True, "account": acc}))
        elif cmd == "list_accounts":
            print(json.dumps({"ok": True, "accounts": list_accounts()}))
        elif cmd == "save_memory":
            res = save_memory(
                payload.get("accountEmail", "admin@mcp-core.local"),
                payload.get("key", ""),
                payload.get("value", ""),
                payload.get("kind", "fact"),
            )
            print(json.dumps({"ok": True, "memory": res}))
        elif cmd == "get_memories":
            rows = get_memories(
                payload.get("accountEmail", "admin@mcp-core.local"),
                payload.get("kind", "fact"),
                int(payload.get("limit", 20)),
            )
            print(json.dumps({"ok": True, "memories": rows}))
        elif cmd == "delete_memory":
            res = delete_memory(
                payload.get("accountEmail", "admin@mcp-core.local"),
                payload.get("key", ""),
            )
            print(json.dumps({"ok": True, **res}))
        elif cmd == "list_tasks":
            rows = list_tasks(
                payload.get("status", ""),
                payload.get("project", ""),
                int(payload.get("limit", 50)),
            )
            print(json.dumps({"ok": True, "tasks": rows}))
        elif cmd == "add_task":
            task = add_task(
                title=payload.get("title", ""),
                description=payload.get("description", ""),
                project=payload.get("project", "general"),
                priority=payload.get("priority", "normal"),
            )
            print(json.dumps({"ok": True, "task": task}))
        elif cmd == "complete_task":
            task = complete_task(
                int(payload.get("taskId", 0)),
                payload.get("outcomeNote", ""),
            )
            print(json.dumps({"ok": True, "task": task}))
        elif cmd == "list_approvals":
            rows = list_approvals(
                payload.get("status", ""),
                payload.get("domain", ""),
                int(payload.get("limit", 50)),
            )
            print(json.dumps({"ok": True, "approvals": rows}))
        elif cmd == "decide_approval":
            row = decide_approval(
                payload.get("approvalId", ""),
                payload.get("decision", ""),
                payload.get("decidedBy", "operator-ui"),
                payload.get("note", ""),
            )
            print(json.dumps({"ok": True, "approval": row}))
        elif cmd == "list_checkpoints":
            rows = get_checkpoints(
                payload.get("sessionId", ""),
                payload.get("status", ""),
                int(payload.get("limit", 15)),
            )
            print(json.dumps({"ok": True, "checkpoints": rows}))
        elif cmd == "ack_checkpoint":
            row = ack_checkpoint(payload.get("checkpointId", ""))
            print(json.dumps({"ok": True, "checkpoint": row}))
        elif cmd == "list_lessons":
            rows = list_lessons(
                payload.get("category", ""),
                int(payload.get("limit", 25)),
            )
            print(json.dumps({"ok": True, "lessons": rows}))
        elif cmd == "radar":
            email = payload.get("accountEmail", "admin@mcp-core.local")
            print(json.dumps({
                "ok": True,
                "tasks": list_tasks(limit=30),
                "approvals": list_approvals(limit=30),
                "checkpoints": get_checkpoints(limit=15),
                "lessons": list_lessons(limit=20),
                "facts": get_memories(email, "fact", 25),
            }))
        elif cmd == "list_directives":
            print(json.dumps({"ok": True, "directives": list_directives()}))
        elif cmd == "mark_directive":
            mark_directive_run(payload.get("directiveId", ""), payload.get("status", "ok"))
            print(json.dumps({"ok": True}))
        elif cmd == "audit_log":
            add_log(
                str(payload.get("level", "INFO")),
                str(payload.get("source", "server")),
                str(payload.get("accountEmail", "admin@mcp-core.local")),
                str(payload.get("action", "EVENT")),
                str(payload.get("detail", "")),
            )
            print(json.dumps({"ok": True}))
        else:
            print(json.dumps({"ok": False, "error": f"Unknown command: {cmd}"}))
            sys.exit(1)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        sys.exit(1)
