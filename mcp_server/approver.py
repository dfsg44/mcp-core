"""
Human-only approval channel.

Approvals can NOT be decided through MCP tools. A human runs, in an interactive terminal:

    python3 mcp_server/server.py approver-init     # once: prints a token and its SHA-256
    export MCP_APPROVER_TOKEN_SHA256=<hash>        # in the server environment (hash only)
    python3 mcp_server/server.py pending
    python3 mcp_server/server.py approve <id>      # prompts for the token (getpass)
    python3 mcp_server/server.py reject  <id>
    python3 mcp_server/server.py approvals-ui [port]  # optional local web dashboard (127.0.0.1:8931)

The token is never stored by the server (only its hash is configured) and the CLI refuses
to run without an interactive TTY, so a model calling tools cannot approve its own requests.
"""

from __future__ import annotations
import getpass
import hashlib
import hmac
import json
import os
import secrets
import sys

import db_manager

ENV_HASH = "MCP_APPROVER_TOKEN_SHA256"


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def verify_token(token: str) -> bool:
    expected = os.environ.get(ENV_HASH, "").strip().lower()
    if len(expected) != 64 or not token:
        return False
    return hmac.compare_digest(_hash(token), expected)


def decide_as_human(approval_id: str, decision: str, token: str, note: str = "") -> dict:
    if decision not in ("approved", "rejected"):
        raise ValueError("decision must be approved or rejected")
    if not verify_token(token):
        raise PermissionError("Invalid or missing approver token.")
    return db_manager.decide_approval(approval_id, decision, decided_by="human-cli", note=note)


def cli(argv: list[str]) -> int:
    cmd = argv[0]
    if cmd == "approvals-ui":
        import approvals_http
        return approvals_http.serve(int(argv[1]) if len(argv) > 1 and argv[1].isdigit() else approvals_http.DEFAULT_PORT)
    db_manager.init_db()
    if cmd == "approver-init":
        token = secrets.token_hex(32)
        print("Approver token (store it in your password manager, shown once):")
        print(token)
        print("\nExport ONLY the hash in the server environment:")
        print(f"export {ENV_HASH}={_hash(token)}")
        return 0
    if cmd == "pending":
        print(json.dumps(db_manager.list_approvals(status="pending", limit=50), ensure_ascii=False, indent=2))
        return 0
    if cmd in ("approve", "reject"):
        if len(argv) < 2:
            print(f"usage: server.py {cmd} <approvalId> [note]", file=sys.stderr)
            return 2
        if not sys.stdin.isatty():
            print("Refusing: approvals require an interactive terminal (TTY).", file=sys.stderr)
            return 3
        token = getpass.getpass("Approver token: ")
        decision = "approved" if cmd == "approve" else "rejected"
        try:
            row = decide_as_human(argv[1], decision, token, " ".join(argv[2:]))
        except (PermissionError, ValueError) as exc:
            print(f"Denied: {exc}", file=sys.stderr)
            return 4
        print(json.dumps({"id": row["id"], "status": row["status"]}))
        return 0
    return 2
