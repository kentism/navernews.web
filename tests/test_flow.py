"""Exercise the rendered form, authenticated fragments and shared budget offline."""
import unittest
from urllib.parse import urlsplit

import httpx
from bs4 import BeautifulSoup
from fastapi.testclient import TestClient
from test_server import Offline


class RenderedSession(Offline, unittest.TestCase):
    def test_https_edge_with_http_upstream(self):
        with TestClient(self.main.app, base_url="https://testserver", follow_redirects=False) as c:
            nonce = c.get("/login").context["csrf_token"]
            self.assertEqual(c.post("/login", data=dict(password=self.key, csrf_token=nonce)).status_code, 303)
            for path in ("/login", "/"):
                with self.subTest(path=path):
                    response = c.get("http://testserver" + path, headers={
                        "cookie": "session=" + c.cookies["session"], "x-forwarded-proto": "https"})
                    self.assertEqual(response.status_code, 200)
                    page = BeautifulSoup(response.text, "html.parser")
                    urls = [tag.get("href") or tag.get("src") for tag in page.select("link[href],script[src]")]
                    assets = [url for url in urls if urlsplit(url).path.startswith("/static/")]
                    self.assertTrue(any("/css/style.css" in url for url in assets))
                    self.assertTrue(any("/js/" in url for url in assets))
                    for url in assets:
                        self.assertTrue(url.startswith("/static/"), url)
                        asset = c.get(url)
                        self.assertEqual(asset.status_code, 200)
                        self.assertIn("text/css" if ".css?" in url else "javascript", asset.headers["content-type"])

    def has_local_asset(self, urls, path):
        return any(parsed.path == path and (not parsed.netloc or parsed.netloc == "testserver")
                   for parsed in map(urlsplit, urls))

    def test_rendered_flow(self):
        self.ledger()
        c = TestClient(self.main.app, base_url="https://testserver", follow_redirects=False)
        self.addCleanup(c.close)
        c.cookies.set("access_token","legacy",domain="testserver.local",path="/")
        login = BeautifulSoup(c.get("/login").text, "html.parser")
        self.assertNotIn("access_token", c.cookies)
        self.assertTrue(self.has_local_asset([link["href"] for link in login.select("link[href]")],
                                             "/static/css/style.css"))
        field = login.select_one('form[action="/login"] input[type="hidden"][name="csrf_token"]')
        self.assertIsNotNone(field)
        nonce = field["value"]
        self.assertEqual(c.post("/login", data=dict(password=self.key, csrf_token=nonce)).status_code, 303)
        response = c.get("/")
        home = BeautifulSoup(response.text, "html.parser")
        self.assertIn("img-src 'self' data: blob:", response.headers["Content-Security-Policy"])
        self.assertTrue(self.has_local_asset([tag["src"] for tag in home.select("script[src]")],
                                             "/static/js/main.js"))
        self.assertIsNotNone(home.select_one('meta[name="csrf-token"]'))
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
