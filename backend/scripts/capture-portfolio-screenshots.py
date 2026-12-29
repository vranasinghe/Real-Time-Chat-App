#!/usr/bin/env python3
"""
UPG-12 §7: Captures clean real portfolio screenshots of the built Dateza web app (`mobile/dist`)
using headless Chrome at 390x844 @2x into `docs/upgrade/screenshots/`.
"""

import http.server
import json
import socketserver
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
DIST_DIR = ROOT / "mobile" / "dist"
OUT_DIR = ROOT / "docs" / "upgrade" / "screenshots"

SHOTS = [
    ("01_welcome.png", "/"),
    ("02_sign_in.png", "/auth/sign-in"),
    ("03_create_account.png", "/auth/create-account"),
    ("04_live_demo.png", "/live-demo"),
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
            self.path = (path + ".html") if html_target.exists() else "/index.html"
        super().do_GET()


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    httpd = socketserver.TCPServer(("127.0.0.1", 0), SpaHandler)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{port}"
    saved = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, channel="chrome", args=["--no-sandbox", "--disable-gpu"])
            ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
            page = ctx.new_page()
            for filename, route in SHOTS:
                page.goto(f"{base}{route}", wait_until="domcontentloaded", timeout=15000)
                page.wait_for_timeout(500)
                dest = OUT_DIR / filename
                page.screenshot(path=str(dest), full_page=False)
                saved.append({"file": f"docs/upgrade/screenshots/{filename}", "bytes": dest.stat().st_size})
            browser.close()
    finally:
        httpd.shutdown()

    print(json.dumps({"ok": True, "screenshots": saved}, indent=2))


if __name__ == "__main__":
    main()
