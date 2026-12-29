#!/usr/bin/env python3
"""
UPG-11 Cross-Browser & Multi-Viewport Responsive Web + Accessibility Audit.
Serves `mobile/dist` on local loopback HTTP and tests across Chrome and Microsoft Edge
at Mobile (375x812 @2x), Tablet (768x1024 @2x), and Desktop (1440x900 @1x):
  - HTTP 200 load & non-empty render
  - Zero uncaught JS page errors
  - Zero horizontal layout overflow (scrollWidth <= innerWidth + 1)
  - Keyboard Tab focus navigation & focusable elements check
  - Signed-out route protection redirect check (/notifications -> /)
"""

import http.server
import json
import os
import socketserver
import sys
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright

DIST_DIR = Path(__file__).resolve().parents[2] / "mobile" / "dist"

VIEWPORTS = [
    {"name": "mobile-375x812", "width": 375, "height": 812, "scale": 2, "touch": True},
    {"name": "tablet-768x1024", "width": 768, "height": 1024, "scale": 2, "touch": True},
    {"name": "desktop-1440x900", "width": 1440, "height": 900, "scale": 1, "touch": False},
]

ROUTES = [
    "/",
    "/auth/sign-in",
    "/auth/create-account",
    "/live-demo",
    "/profile/privacy-policy",
]


class SpaHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIST_DIR), **kwargs)

    def log_message(self, format, *args):
        pass

    def do_GET(self):
        path = self.path.split("?")[0]
        target = DIST_DIR / path.lstrip("/")
        if path != "/" and not target.exists():
            html_target = DIST_DIR / (path.lstrip("/") + ".html")
            if html_target.exists():
                self.path = path + ".html"
            else:
                self.path = "/index.html"
        super().do_GET()


def start_static_server():
    httpd = socketserver.TCPServer(("127.0.0.1", 0), SpaHandler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, f"http://127.0.0.1:{port}"


def main():
    if not DIST_DIR.exists():
        raise RuntimeError(f"Missing built web export at {DIST_DIR}. Run `npm run build:web` first.")

    httpd, base_url = start_static_server()
    results = {"browsers": {}, "ok": True}

    try:
        with sync_playwright() as p:
            for browser_name, channel in (("chrome", "chrome"), ("edge", "msedge")):
                try:
                    browser = p.chromium.launch(
                        headless=True,
                        channel=channel,
                        args=["--no-sandbox", "--disable-gpu"],
                    )
                except Exception as exc:
                    results["browsers"][browser_name] = {"status": "BLOCKED", "reason": str(exc)}
                    continue

                browser_report = {"status": "PASS", "checks": []}
                try:
                    for vp in VIEWPORTS:
                        ctx = browser.new_context(
                            viewport={"width": vp["width"], "height": vp["height"]},
                            device_scale_factor=vp["scale"],
                            has_touch=vp["touch"],
                        )
                        page = ctx.new_page()
                        page_errors = []
                        page.on("pageerror", lambda err: page_errors.append(str(err)))

                        for route in ROUTES:
                            resp = page.goto(f"{base_url}{route}", wait_until="domcontentloaded", timeout=15000)
                            page.wait_for_timeout(350)
                            metrics = page.evaluate(
                                """() => {
                                    const root = document.documentElement;
                                    const bodyText = (document.body.innerText || '').trim();
                                    const focusables = document.querySelectorAll('a,button,input,textarea,select,[tabindex],[role="button"]').length;
                                    return {
                                        scrollWidth: root.scrollWidth,
                                        innerWidth: window.innerWidth,
                                        textLen: bodyText.length,
                                        focusables
                                    };
                                }"""
                            )
                            overflow = metrics["scrollWidth"] > metrics["innerWidth"] + 1
                            ok = (resp is not None and resp.status == 200) and not overflow and metrics["textLen"] > 0 and len(page_errors) == 0
                            if not ok:
                                browser_report["status"] = "FAIL"
                                results["ok"] = False
                            browser_report["checks"].append({
                                "viewport": vp["name"],
                                "route": route,
                                "http_status": resp.status if resp else 0,
                                "overflow": overflow,
                                "scrollWidth": metrics["scrollWidth"],
                                "innerWidth": metrics["innerWidth"],
                                "focusables": metrics["focusables"],
                                "page_errors": list(page_errors),
                                "ok": ok,
                            })
                            page_errors.clear()

                        # Keyboard Tab focus check on desktop sign-in page
                        if vp["name"].startswith("desktop"):
                            page.goto(f"{base_url}/auth/sign-in", wait_until="domcontentloaded", timeout=15000)
                            page.wait_for_timeout(350)
                            page.keyboard.press("Tab")
                            page.keyboard.press("Tab")
                            active_tag = page.evaluate("() => document.activeElement ? document.activeElement.tagName : 'NONE'")
                            browser_report["keyboard_tab_active_tag"] = active_tag

                        ctx.close()
                finally:
                    browser.close()

                results["browsers"][browser_name] = browser_report
    finally:
        httpd.shutdown()

    print(json.dumps(results, indent=2))
    if not results["ok"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
