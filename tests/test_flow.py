"""Exercise the rendered form, authenticated fragments and shared budget offline."""
import unittest

import httpx
from bs4 import BeautifulSoup
from fastapi.testclient import TestClient
from test_server import Offline


class RenderedSession(Offline, unittest.TestCase):
    def test_rendered_flow(self):
        self.ledger()
        c = TestClient(self.main.app, base_url="https://testserver", follow_redirects=False)
        self.addCleanup(c.close)
        c.cookies.set("access_token","legacy",domain="testserver.local",path="/")
        login = BeautifulSoup(c.get("/login").text, "html.parser")
        self.assertNotIn("access_token", c.cookies)
        self.assertTrue(login.select_one('link[href="/static/css/style.css"]'))
        nonce = login.select_one('input[name="csrf_token"]')["value"]
        self.assertEqual(c.post("/login", data=dict(password=self.key, csrf_token=nonce)).status_code, 303)
        home = BeautifulSoup(c.get("/").text, "html.parser")
        self.assertIn("img-src 'self' data: blob:", home.select_one('meta[http-equiv]')["content"])
        self.assertTrue(home.select_one('script[src="/static/js/main.js"]'))
        c.headers["X-CSRF-Token"] = home.select_one('meta[name="csrf-token"]')["content"]
        self.send.return_value = httpx.Response(200, json={"total": 1, "items": [{
            "title": "검증 &lt;img onerror=bad&gt;", "link": "https://example.org/1",
            "originallink": "javascript:bad", "description": "모의 기사"
        }]})
        data = dict(keyword="검증", client_id="fixture-flow")
        result = BeautifulSoup(c.post("/search-results", data=data).text, "html.parser")
        self.assertIn("<img", result.select_one(".news-title").text)
        self.assertFalse(result.select("img,script,a[href^='javascript:']"))
        self.assertEqual(c.get("/api/status").json()["used"], 1)
        for path in ["/api/watch", "/api/unwatch"]:
            self.assertEqual(c.post(path, data=data).status_code, 200)
        self.assertEqual(c.post("/logout").status_code, 204)
        self.assertEqual(c.get("/clippings-tab").status_code, 401)
