"""Optional local integration test. Run with python -B -m unittest discover -s tests -p chrome_flow.py."""
import os
import secrets
import socket
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
import uvicorn
from playwright.sync_api import sync_playwright, expect

import main
import scraper


class ChromeFlow(unittest.TestCase):
    def test_desktop_and_mobile(self):
        password = secrets.token_urlsafe()
        fixture = dict(APP_ACCESS_KEY=password, NAVER_CLIENT_ID="fixture", NAVER_CLIENT_SECRET="fixture",
                       COOKIE_SECURE="0", NAVER_POLICY="new")
        result = {"total": 1, "items": [dict(title="한글 &lt;img&gt; 보도", description="제공 요약",
                  pubDate="Sat, 26 Dec 2026 01:00:00 +0900", link="https://news.example.org/a")]}
        ledger = scraper.Budget(":memory:")
        self.addCleanup(ledger.db.close)
        with patch.dict(os.environ, fixture), patch.object(scraper, "budget", ledger), \
                patch.object(httpx.AsyncClient, "send", return_value=httpx.Response(200,json=result)), \
                socket.socket() as sock, sync_playwright() as pw:
            sock.bind(("127.0.0.1",0))
            base = "http://127.0.0.1:" + str(sock.getsockname()[1])
            server = uvicorn.Server(uvicorn.Config(main.app, access_log=False, log_level="error"))
            thread = threading.Thread(target=server.run, kwargs={"sockets":[sock]}, daemon=True)
            thread.start()
            try:
                for _ in range(100):
                    if server.started:
                        break
                    time.sleep(.05)
                self.assertTrue(server.started)
                browser = pw.chromium.launch(channel="chrome", args=["--disable-background-networking"])
                for width in (1440,390):
                    with self.subTest(width=width):
                        context = browser.new_context(viewport={"width":width,"height":900},
                            is_mobile=width<600, has_touch=width<600, service_workers="block",
                            permissions=["clipboard-read","clipboard-write"])
                        def route(request):
                            url = request.request.url
                            if url.startswith(base+"/"):
                                return request.continue_()
                            if url.endswith("toastui-editor-all.min.js") and os.getenv("TEST_TOAST_JS"):
                                return request.fulfill(path=Path(os.environ["TEST_TOAST_JS"]),content_type="application/javascript")
                            if url.endswith("toastui-editor.min.css") and os.getenv("TEST_TOAST_CSS"):
                                return request.fulfill(path=Path(os.environ["TEST_TOAST_CSS"]),content_type="text/css")
                            if url.endswith("toastui-editor-dark.min.css") and os.getenv("TEST_TOAST_CSS"):
                                return request.fulfill(path=Path(os.environ["TEST_TOAST_CSS"]).parent/"theme/toastui-editor-dark.css",content_type="text/css")
                            request.abort()
                        context.route("**/*",route)
                        context.add_init_script("localStorage.setItem('navernews_default_keywords','[]')")
                        try:
                            self.exercise(context,base,password,width)
                        finally:
                            context.close()
                browser.close()
            finally:
                server.should_exit = True
                thread.join(8)

    def exercise(self,context,base,password,width):
        page = context.new_page()
        errors = []
        page.on("pageerror",lambda err:errors.append(str(err)))
        page.set_default_timeout(4500)
        page.goto(base+"/login")
        page.fill("[name=password]",password)
        page.click(".login-submit")
        expect(page.locator("#homeTabBtn")).to_be_visible()
        page.wait_for_load_state()
        self.capture(page,width,"home")
        self.assertTrue(page.evaluate("typeof window.handleSearch === 'function'"),errors)
        page.fill("#keyword","한글")
        page.press("#keyword","Enter")
        try:
            expect(page.locator(".news-card")).to_have_count(1)
        except AssertionError:
            self.fail(str(errors)+page.locator("#searchPanelsContainer").inner_text()[:500])
        page.click("#advancedSearchToggleBtn")
        page.click("#resultFilters summary")
        page.click("#apiDetails summary")
        expect(page.locator("#apiDetails summary")).to_be_in_viewport()
        page.click("#advancedSearchToggleBtn")
        page.click(".watch-switch")
        expect(page.locator(".watch-checkbox")).to_be_checked()
        peer = context.new_page()
        peer.goto(base+"/")
        self.assertTrue(peer.evaluate("NewsAlerts.watching()"))
        peer.click("#clippingsBtn")
        expect(peer.locator("#streamStatus")).to_contain_text("연결됨")
        self.assertNotEqual(peer.evaluate("NewsAlerts.clientId"),page.evaluate("NewsAlerts.clientId"))
        peer.close()
        self.capture(page,width,"search")
        page.click(".btn-clip-trigger")
        page.locator(".clip-popup-menu").get_by_text("기타",exact=True).click()
        page.click("#clippingsBtn")
        expect(page.locator(".report-row")).to_have_count(1)
        if os.getenv("TEST_TOAST_JS"):
            expect(page.locator(".toastui-editor-defaultUI")).to_have_count(1)
        page.evaluate("window.scrollTo({top:0,behavior:'instant'})")
        self.capture(page,width,"report")
        page.click("#copyTextBtn")
        copied = page.evaluate("navigator.clipboard.readText()").replace("\r\n","\n")
        self.assertIn("한글 <img> 보도 (12.26.)\nhttps://news.example.org/a",copied)
        page.click("#report-manager summary")
        page.locator(".report-row select").select_option("위원회 관련")
        page.locator("#report-manager").get_by_role("button",name="삭제",exact=True).click()
        page.locator("#report-manager").get_by_role("button",name="되돌리기",exact=True).click()
        expect(page.locator(".report-row")).to_have_count(1)
        page.reload()
        page.click("#clippingsBtn")
        expect(page.locator(".report-row select")).to_have_value("위원회 관련")
        if os.getenv("TEST_TOAST_JS"):
            editor = page.locator(".toastui-editor-ww-container [contenteditable=true]")
            editor.click()
            page.keyboard.press("Control+End")
            page.keyboard.press("Enter")
            page.keyboard.insert_text("추가 문구")
            expect(page.locator("#report-status")).to_contain_text("자유 편집본")
            page.click("#copyTextBtn")
            edited = page.evaluate("navigator.clipboard.readText()").replace("\r\n","\n")
            self.assertIn("추가 문구",edited)
            self.assertIn("한글 <img> 보도 (12.26.)\nhttps://news.example.org/a",edited)
            legacy = "**기존 보고서**\n\n<https://example.org/legacy>"
            page.evaluate("""raw => {
                localStorage.removeItem('news.reports.v1');
                localStorage.setItem('clippedTextContent',raw);
            }""",legacy)
            page.reload()
            page.click("#clippingsBtn")
            expect(editor.locator("strong")).to_contain_text("기존 보고서")
            expect(editor.locator("a")).to_have_attribute("href","https://example.org/legacy")
            self.assertEqual(page.evaluate("localStorage.getItem('clippedTextContent')"),legacy)
            self.assertIsNone(page.evaluate("localStorage.getItem('news.reports.v1')"))
        page.click("#logoutBtn")
        expect(page.locator(".login-submit")).to_be_visible()
        self.assertFalse(errors,errors)

    def capture(self,page,width,name):
        if os.getenv("TEST_SHOTS"):
            page.screenshot(path=Path(os.environ["TEST_SHOTS"])/f"{name}-{width}.png")
        self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"),width+1)
