"""
M3 browser engine: one persistent Chrome/Chromium context (isolated profile, sessions survive restarts),
driven by a dedicated worker thread (Playwright's sync API is thread-bound).

- Main-frame navigations outside the allowlist are aborted at the network layer (redirects included).
- Console errors, page errors, failed requests and HTTP >= 400 responses are collected per page.
"""

from __future__ import annotations
import atexit
import collections
import os
import queue
import shutil
import threading
from concurrent.futures import Future
from typing import Any, Callable


class BrowserUnavailable(RuntimeError):
    pass


SNAPSHOT_JS = r"""
(max) => {
  const sel = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[role=option],[role=switch],[onclick],[contenteditable=""],[contenteditable="true"]';
  document.querySelectorAll('[data-mcp-ref]').forEach(e => e.removeAttribute('data-mcp-ref'));
  const out = []; let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    if (r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none') continue;
    const ref = 'e' + (++n); el.setAttribute('data-mcp-ref', ref);
    const label = (el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) ||
      el.placeholder || el.innerText || el.value || el.title || el.alt || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    const t = (el.type || '').toLowerCase();
    out.push({ref, tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || '', type: t, name: label,
      href: el.tagName === 'A' ? (el.getAttribute('href') || '').slice(0, 120) : '',
      value: (t === 'password' ? '' : String(el.value || '').slice(0, 60)),
      disabled: !!el.disabled, checked: !!el.checked, inViewport: r.top < innerHeight && r.bottom > 0});
    if (n >= max) break;
  }
  return out;
}
"""

ELEMENT_INFO_JS = r"""
(el) => {
  const f = el.closest('form');
  const txt = (el.getAttribute('aria-label') || el.innerText || el.value || el.title || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  const t = (el.type || '').toLowerCase();
  return {tag: el.tagName.toLowerCase(), type: t, role: el.getAttribute('role') || '', text: txt,
    name: (el.name || '').toLowerCase(), id: (el.id || '').toLowerCase(), ac: (el.getAttribute('autocomplete') || '').toLowerCase(),
    formSensitive: !!(f && f.querySelector('input[type=password], input[autocomplete^=cc-], input[name*=card i], input[name*=cvv i], input[name*=cvc i]')),
    isSubmit: !!(f && ((el.tagName === 'BUTTON' && (t === 'submit' || !el.getAttribute('type'))) || (el.tagName === 'INPUT' && t === 'submit')))};
}
"""

DIAGNOSE_JS = r"""
() => {
  const f = [];
  const add = (severity, kind, detail, count) => f.push({severity, kind, detail, count: count || 1});
  if (!document.title.trim()) add('medium', 'missing-title', 'Page has no <title>.');
  if (!document.documentElement.lang) add('low', 'missing-lang', '<html> has no lang attribute.');
  if (!document.querySelector('meta[name=viewport]')) add('medium', 'missing-viewport', 'No viewport meta tag (bad on mobile).');
  const imgs = [...document.images].filter(i => i.complete && i.naturalWidth === 0 && i.src);
  if (imgs.length) add('high', 'broken-images', imgs.slice(0, 5).map(i => i.src.slice(0, 100)).join(' | '), imgs.length);
  const noAlt = [...document.images].filter(i => !i.hasAttribute('alt'));
  if (noAlt.length) add('low', 'images-without-alt', 'Images missing alt text.', noAlt.length);
  const badLinks = [...document.querySelectorAll('a')].filter(a => { const h = (a.getAttribute('href') || '').trim(); return h === '' || h === '#' || h.toLowerCase().startsWith('javascript:'); });
  if (badLinks.length) add('medium', 'dead-links', 'Links with empty/#/javascript: href.', badLinks.length);
  const unnamed = [...document.querySelectorAll('button,[role=button],a')].filter(e => !(e.getAttribute('aria-label') || e.innerText || e.title || e.value || '').trim() && !e.querySelector('img[alt]'));
  if (unnamed.length) add('medium', 'unnamed-controls', 'Buttons/links without accessible name.', unnamed.length);
  const unlabeled = [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]),select,textarea')].filter(e => !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.placeholder);
  if (unlabeled.length) add('medium', 'unlabeled-inputs', 'Form fields without label/aria-label/placeholder.', unlabeled.length);
  const ids = {}; document.querySelectorAll('[id]').forEach(e => ids[e.id] = (ids[e.id] || 0) + 1);
  const dup = Object.keys(ids).filter(k => ids[k] > 1);
  if (dup.length) add('low', 'duplicate-ids', dup.slice(0, 5).join(', '), dup.length);
  if (document.documentElement.scrollWidth > innerWidth + 4) add('medium', 'horizontal-overflow', 'Page scrolls horizontally (scrollWidth > viewport).');
  const forms = [...document.querySelectorAll('form')].filter(x => !x.querySelector('[type=submit],button'));
  if (forms.length) add('low', 'forms-without-submit', 'Forms without a submit control.', forms.length);
  const t = performance.getEntriesByType('navigation')[0];
  const perf = t ? {domContentLoadedMs: Math.round(t.domContentLoadedEventEnd), loadMs: Math.round(t.loadEventEnd)} : {};
  return {findings: f, perf};
}
"""


class BrowserEngine:
    def __init__(self) -> None:
        self._q: queue.Queue = queue.Queue()
        self._thread: threading.Thread | None = None
        self._start_lock = threading.Lock()
        self.pw: Any = None
        self.ctx: Any = None
        self.active: Any = None
        self.logs: dict[Any, collections.deque] = {}
        self.url_ok: Callable[[str], bool] = lambda _u: False

    # ---- worker thread plumbing ----
    def _loop(self) -> None:
        while True:
            item = self._q.get()
            if item is None:
                break
            fn, fut = item
            try:
                fut.set_result(fn())
            except BaseException as exc:  # noqa: BLE001
                fut.set_exception(exc)
        self._shutdown()

    def run(self, fn: Callable[[], Any], timeout: float = 120) -> Any:
        with self._start_lock:
            if self._thread is None or not self._thread.is_alive():
                self.pw = self.ctx = self.active = None
                self._thread = threading.Thread(target=self._loop, daemon=True, name="mcp-browser")
                self._thread.start()
        fut: Future = Future()
        self._q.put((fn, fut))
        return fut.result(timeout=timeout)

    def close(self) -> None:
        if self._thread and self._thread.is_alive():
            self._q.put(None)
            self._thread.join(timeout=10)

    def _shutdown(self) -> None:
        try:
            if self.ctx:
                self.ctx.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            if self.pw:
                self.pw.stop()
        except Exception:  # noqa: BLE001
            pass
        self.pw = self.ctx = self.active = None

    # ---- runs inside the worker thread ----
    def ensure(self, url_ok: Callable[[str], bool], headless: bool, profile_dir: str) -> None:
        self.url_ok = url_ok
        if self.ctx is not None:
            try:
                _ = self.ctx.pages
                return
            except Exception:  # noqa: BLE001
                self.ctx = None
        try:
            from playwright.sync_api import sync_playwright
        except ImportError as exc:
            raise BrowserUnavailable("Playwright is not installed (pip install playwright).") from exc
        if self.pw is None:
            self.pw = sync_playwright().start()
        kw: dict[str, Any] = {
            "user_data_dir": profile_dir,
            "headless": headless,
            "viewport": {"width": 1366, "height": 850},
            "accept_downloads": False,
        }
        channel = os.environ.get("MCP_BROWSER_CHANNEL") or (
            "chrome" if (shutil.which("google-chrome") or shutil.which("google-chrome-stable")) else None
        )
        if channel:
            kw["channel"] = channel
        try:
            self.ctx = self.pw.chromium.launch_persistent_context(**kw)
        except Exception as exc:  # noqa: BLE001
            raise BrowserUnavailable(
                f"Could not launch the browser ({str(exc).splitlines()[0][:200]}). Install Chrome or run: playwright install chromium"
            ) from exc
        self.ctx.set_default_timeout(8000)
        self.ctx.set_default_navigation_timeout(20000)
        self.ctx.route("**/*", self._route)
        self.ctx.on("page", self._attach)
        for p in self.ctx.pages:
            self._attach(p)
        self.active = self.ctx.pages[0] if self.ctx.pages else self.ctx.new_page()

    def _route(self, route: Any) -> None:
        try:
            req = route.request
            if req.resource_type == "document" and req.frame.parent_frame is None and not self.url_ok(req.url):
                self._log_for(req.frame.page, "blocked", f"Navigation blocked by allowlist: {req.url[:150]}")
                route.abort("blockedbyclient")
                return
        except Exception:  # noqa: BLE001
            pass
        try:
            route.continue_()
        except Exception:  # noqa: BLE001
            pass

    def _log_for(self, page: Any, kind: str, text: str) -> None:
        buf = self.logs.get(page)
        if buf is not None:
            buf.append({"kind": kind, "text": text[:300]})

    def _attach(self, page: Any) -> None:
        self.logs[page] = collections.deque(maxlen=120)
        page.on("console", lambda m: self._log_for(page, "console-" + m.type, m.text) if m.type in ("error", "warning") else None)
        page.on("pageerror", lambda e: self._log_for(page, "page-error", str(e)))
        page.on("requestfailed", lambda r: self._log_for(page, "request-failed", f"{r.method} {r.url[:150]} ({r.failure})"))
        page.on("response", lambda r: self._log_for(page, "http-error", f"{r.status} {r.request.method} {r.url[:150]}") if r.status >= 400 else None)
        page.on("close", lambda: self._on_close(page))

    def _on_close(self, page: Any) -> None:
        self.logs.pop(page, None)
        if self.active is page:
            self.active = None

    def current(self) -> Any:
        if self.active is None or self.active.is_closed():
            pages = [p for p in self.ctx.pages if not p.is_closed()]
            self.active = pages[-1] if pages else self.ctx.new_page()
        return self.active


_ENGINE = BrowserEngine()
atexit.register(_ENGINE.close)


def get_engine() -> BrowserEngine:
    return _ENGINE
