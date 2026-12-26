"""Local ASGI checks. No lifespan polling, external network or real keys."""
import os
import secrets
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient


class Baseline(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        env = patch.dict(os.environ, APP_ACCESS_KEY=secrets.token_urlsafe(32),
                         NAVER_CLIENT_ID="fixture", NAVER_CLIENT_SECRET="fixture")
        env.start()
        cls.addClassCleanup(env.stop)
        import main
        cls.main = main
        cls.client = TestClient(main.app, base_url="https://testserver", follow_redirects=False)
        cls.addClassCleanup(cls.client.close)

    def test_koyeb_health(self):
        with patch("httpx.AsyncClient.send", side_effect=AssertionError("offline")) as send:
            response = self.client.get("/healthz")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), {"status": "ok"})
            self.assertNotIn("set-cookie", response.headers)
            self.assertEqual(self.client.get("/api/status").status_code, 401)
            send.assert_not_called()

    def test_unauthenticated(self):
        with patch("httpx.AsyncClient.send", side_effect=AssertionError("offline")):
            for path in ("/api/search", "/search-results", "/api/watch",
                         "/api/unwatch", "/api/sync-watch"):
                with self.subTest(path=path):
                    body = ({"json": {"client_id": "fixture", "keywords": []}}
                            if path.endswith("sync-watch") else
                            {"data": {"keyword": "한글", "client_id": "fixture"}})
                    self.assertEqual(self.client.post(path, **body).status_code, 401)

    def test_no_article_proxy(self):
        self.assertNotIn("/api/article", {getattr(r, "path", "") for r in self.main.app.routes})

    def test_highlight(self):
        result = self.main.highlight_keyword("<i>한글</i>", "한글")
        self.assertNotIn("<i>", str(result))
        self.assertIn("<mark", str(result))
