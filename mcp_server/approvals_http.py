"""
Human-only approvals dashboard (local HTTP).

Start it yourself, in an interactive terminal:   python3 mcp_server/server.py approvals-ui [port]
Then open http://127.0.0.1:8931 and paste your approver token (the one from `approver-init`).

Security model:
- Separate listener, bound to 127.0.0.1 only. It is NOT part of the MCP server and exposes no MCP tool.
- Every API call needs the approver token (X-Approver-Token header, checked against MCP_APPROVER_TOKEN_SHA256).
  The token lives only in the page's memory: never in the URL, a cookie or localStorage.
- Host header must be loopback (anti DNS-rebinding); POST needs a same-origin Origin and a custom header (anti CSRF).
- No CORS headers. Failed token attempts lock the client out for 60 s after 5 tries.
"""

from __future__ import annotations
import http.server
import json
import os
import sys
import threading
import time
from urllib.parse import urlparse

import approver
import db_manager

DEFAULT_PORT = 8931
_MAX_BODY = 4096
_FAILS: dict[str, list[float]] = {}
_FAIL_LOCK = threading.Lock()

PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>MCP approvals</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:15px system-ui;max-width:760px;margin:2rem auto;padding:0 1rem}
.card{border:1px solid #8884;border-radius:8px;padding:.8rem 1rem;margin:.8rem 0}
pre{white-space:pre-wrap;word-break:break-word;font-size:12px;background:#8881;padding:.5rem;border-radius:6px}
button{padding:.4rem .9rem;margin-right:.4rem;cursor:pointer}.ok{color:#1a7f37}.no{color:#b42318}</style></head><body>
<h2>Pending approvals</h2>
<form id="f" autocomplete="on"><input type="text" name="username" value="approver" autocomplete="username" hidden>
<input id="tok" name="password" type="password" placeholder="Approver token" size="40" autocomplete="current-password">
<button id="go" type="submit">Load</button> <span id="msg"></span></form><div id="list"></div>
<script>
let T = '';
const $ = id => document.getElementById(id);
const say = (t, c) => { $('msg').textContent = t; $('msg').className = c || ''; };
async function api(path, body) {
  const r = await fetch(path, {method: body ? 'POST' : 'GET', headers: {'X-Approver-Token': T, 'X-Requested-With': 'approvals-ui', 'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}
async function load(quiet) {
  T = $('tok').value || T;
  try {
    const rows = await api('/api/pending'); const box = $('list'); box.textContent = '';
    document.title = rows.length ? '(' + rows.length + ') MCP approvals' : 'MCP approvals';
    say(rows.length ? rows.length + ' pending' : 'Nothing pending', 'ok');
    for (const a of rows) {
      const d = document.createElement('div'); d.className = 'card';
      const h = document.createElement('b'); h.textContent = a.domain + ' / ' + a.action + '  [' + a.risk_level + ']';
      const s = document.createElement('div'); s.textContent = a.summary;
      const p = document.createElement('pre'); p.textContent = a.payload_json;
      const idl = document.createElement('small'); idl.textContent = a.id + '  ' + (a.created_at || '');
      const yes = document.createElement('button'); yes.textContent = 'Approve';
      const no = document.createElement('button'); no.textContent = 'Reject';
      yes.onclick = () => decide(a.id, 'approved'); no.onclick = () => decide(a.id, 'rejected');
      d.append(h, s, p, idl, document.createElement('br'), yes, no); box.append(d);
    }
  } catch (e) { if (!quiet) say(e.message, 'no'); }
}
async function decide(id, decision) {
  try { await api('/api/decide', {id, decision}); await load(); say(decision, decision === 'approved' ? 'ok' : 'no'); }
  catch (e) { say(e.message, 'no'); }
}
$('f').onsubmit = e => { e.preventDefault(); load(); };
$('tok').addEventListener('change', () => { if ($('tok').value) load(); });
setInterval(() => { if (T) load(true); }, 4000);
</script></body></html>"""


def _client_blocked(ip: str) -> bool:
    now = time.time()
    with _FAIL_LOCK:
        fails = [t for t in _FAILS.get(ip, []) if now - t < 60]
        _FAILS[ip] = fails
        return len(fails) >= 5


def _record_fail(ip: str) -> None:
    with _FAIL_LOCK:
        _FAILS.setdefault(ip, []).append(time.time())


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "approvals-ui"

    def log_message(self, *args: object) -> None:  # keep tokens/ids out of logs
        pass

    def _send(self, code: int, body: bytes, ctype: str = "application/json") -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code: int, obj: object) -> None:
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
        return host in ("127.0.0.1", "localhost", "::1")

    def _authed(self) -> bool:
        ip = self.client_address[0]
        if _client_blocked(ip):
            self._json(429, {"error": "Too many failed attempts; wait 60 seconds."})
            return False
        if not approver.verify_token(self.headers.get("X-Approver-Token", "")):
            _record_fail(ip)
            self._json(401, {"error": "Invalid or missing approver token."})
            return False
        return True

    def do_GET(self) -> None:  # noqa: N802
        if not self._host_ok():
            return self._json(403, {"error": "Bad Host header."})
        path = urlparse(self.path).path
        if path == "/":
            return self._send(200, PAGE.encode("utf-8"), "text/html")
        if path == "/api/pending":
            if not self._authed():
                return
            return self._json(200, db_manager.list_approvals(status="pending", limit=50))
        self._json(404, {"error": "Not found."})

    def do_POST(self) -> None:  # noqa: N802
        if not self._host_ok():
            return self._json(403, {"error": "Bad Host header."})
        if urlparse(self.path).path != "/api/decide":
            return self._json(404, {"error": "Not found."})
        origin = self.headers.get("Origin", "")
        host = self.headers.get("Host", "")
        if origin not in (f"http://{host}",) or self.headers.get("X-Requested-With") != "approvals-ui":
            return self._json(403, {"error": "Cross-origin request refused."})
        if not self._authed():
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > _MAX_BODY:
                raise ValueError("bad length")
            data = json.loads(self.rfile.read(length))
            approval_id, decision = str(data["id"]), str(data["decision"])
            token = self.headers.get("X-Approver-Token", "")
            row = approver.decide_as_human(approval_id, decision, token, note="via approvals-ui")
        except (ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
            return self._json(400, {"error": f"Bad request: {str(exc)[:120]}"})
        except Exception as exc:  # noqa: BLE001  (e.g. unknown id / already decided)
            return self._json(409, {"error": str(exc)[:200]})
        self._json(200, {"id": row["id"], "status": row["status"]})


def make_server(port: int = DEFAULT_PORT) -> http.server.ThreadingHTTPServer:
    return http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)


def _notify_loop() -> None:
    """Desktop notification (notify-send) for each new pending approval. Best effort, never raises."""
    import shutil
    import subprocess

    seen: set[str] = set()
    exe = shutil.which("notify-send")
    while True:
        try:
            for a in db_manager.list_approvals(status="pending", limit=50):
                if a["id"] not in seen:
                    seen.add(a["id"])
                    if exe:
                        subprocess.run([exe, "-u", "critical", "Approval needed", f"{a['domain']}/{a['action']}: {a['summary'][:120]}"], timeout=5, check=False)
        except Exception:  # noqa: BLE001
            pass
        time.sleep(4)


def serve(port: int = DEFAULT_PORT) -> int:
    if not sys.stdin.isatty():
        print("Refusing: the approvals UI must be started by a human in an interactive terminal (TTY).", file=sys.stderr)
        return 3
    if len(os.environ.get(approver.ENV_HASH, "").strip()) != 64:
        print(f"Set {approver.ENV_HASH} first (run `server.py approver-init`).", file=sys.stderr)
        return 2
    db_manager.init_db()
    try:
        srv = make_server(port)
    except OSError as exc:
        print(f"Cannot bind 127.0.0.1:{port} ({exc.strerror}). An approvals UI may already be running; stop it or pass another port.", file=sys.stderr)
        return 5
    print(f"Approvals UI on http://127.0.0.1:{srv.server_port}  (Ctrl+C to stop)")
    threading.Thread(target=_notify_loop, daemon=True).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0

