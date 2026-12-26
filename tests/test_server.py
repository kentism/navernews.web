"""Offline regression suite. All credentials, sessions and quota ledgers are fixtures."""
import asyncio
import json
import os
import secrets
import time
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient


class Offline:
    def setUp(self):
        self.key = secrets.token_urlsafe()
        env = patch.dict(os.environ, APP_ACCESS_KEY=self.key, NAVER_CLIENT_ID="fixture",
                         NAVER_CLIENT_SECRET="fixture", NAVER_POLICY="new", COOKIE_SECURE="1")
        env.start()
        self.addCleanup(env.stop)
        import main
        import scraper
        self.main = main
        self.s = scraper
        mock = patch("httpx.AsyncClient.send", return_value=httpx.Response(200, json={"items": []}))
        self.send = mock.start()
        self.addCleanup(mock.stop)

    def ledger(self):
        limit = self.s.Budget(":memory:")
        self.addCleanup(limit.db.close)
        mock = patch.object(self.s, "budget", limit)
        mock.start()
        self.addCleanup(mock.stop)
        return limit


class Security(Offline, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.c = TestClient(self.main.app, base_url="https://testserver", follow_redirects=False)
        self.addCleanup(self.c.close)

    def login(self):
        token = self.c.get("/login").context["csrf_token"]
        res = self.c.post("/login", data={"password": self.key, "csrf_token": token})
        self.assertEqual(res.status_code, 303)
        cookie = res.headers["set-cookie"].lower()
        for flag in ("secure", "httponly", "samesite=strict", "max-age"):
            self.assertIn(flag, cookie)
        self.assertFalse(self.key in res.headers["set-cookie"])
        self.c.headers["X-CSRF-Token"] = self.c.get("/").context["csrf_token"]

    def test_private(self):
        for path in ("/api/status", "/clippings-tab", "/api/stream/notifications"):
            with self.subTest(path=path):
                self.assertEqual(self.c.get(path).status_code, 401)
        self.assertEqual(self.c.post("/logout").status_code, 401)

    def test_required_key(self):
        with patch.dict(os.environ, APP_ACCESS_KEY=""):
            with self.assertRaisesRegex(RuntimeError, "APP_ACCESS_KEY required"):
                with TestClient(self.main.app):
                    self.fail("startup must fail closed")

    def test_errors(self):
        self.ledger()
        self.login()
        with patch("main.fetch_news", side_effect=RuntimeError("private detail")):
            result = self.c.post("/search-results", data={"keyword": "test"})
            self.assertEqual(result.status_code, 500)
            self.assertEqual(result.json(), {"error": "internal"})
        with patch.dict(os.environ, NAVER_CLIENT_SECRET=""):
            result = self.c.post("/api/search", data={"keyword": "test"})
            self.assertEqual(result.json(), {"error": "naver_auth"})
        self.send.assert_not_awaited()

    def test_login_and_logout(self):
        self.assertEqual(self.c.post("/login", data={"password": self.key}).status_code, 403)
        self.login()
        old = self.c.cookies.get("session")
        for path in ("/api/search", "/search-results", "/api/watch", "/api/unwatch",
                     "/api/sync-watch", "/logout"):
            self.assertEqual(self.c.post(path, headers={"X-CSRF-Token": "wrong"}).status_code, 403)
        self.assertEqual(self.c.post("/logout").status_code, 204)
        self.c.cookies.set("session", old)
        self.assertEqual(self.c.get("/api/status").status_code, 401)

    def test_expiry(self):
        self.login()
        self.main.sessions[self.c.cookies["session"]].expires = 0
        self.assertEqual(self.c.get("/clippings-tab").status_code, 401)

    def test_throttle(self):
        self.main.attempts.clear()
        self.addCleanup(self.main.attempts.clear)
        token = self.c.get("/login").context["csrf_token"]
        for i in range(6):
            res = self.c.post("/login", data={"password": "wrong", "csrf_token": token},
                              headers={"X-Forwarded-For": f"192.0.2.{i}"})
        self.assertEqual(res.status_code, 429)

    def test_contract(self):
        self.ledger()
        self.login()
        data = {"keyword": "offline"}
        self.assertEqual(self.c.post("/api/search", data=data).json(),
                         dict(items=[], total=0, raw_count=0, next_start=0, has_more=False))
        self.assertIn("검색 결과가 없습니다", self.c.post("/search-results", data=data).text)
        self.assertEqual(self.c.post("/api/search", data=dict(data, start=182)).status_code, 400)
        self.send.return_value = httpx.Response(401, text="private detail")
        res = self.c.post("/search-results", data=dict(data, refresh="true"))
        self.assertEqual(res.json(), {"error": "naver_auth"})
        status = self.c.get("/api/status").json()
        self.assertEqual((status["used"], status["remaining"], status["error"]), (2, 4998, "naver_auth"))
        self.assertTrue(status["last_success"])


class Policy(Offline, unittest.IsolatedAsyncioTestCase):
    async def test_modes(self):
        self.ledger()
        for policy, now, legacy in (("new", 0, False), ("legacy", 0, True),
                                    ("legacy", self.s.CUTOFF, False)):
            with patch.dict(os.environ, NAVER_POLICY=policy), patch("scraper.time.time", return_value=now):
                await self.s.fetch_news("mode", start=181, refresh=True)
                params = self.send.call_args.args[0].url.params
                self.assertEqual(params.get("sort"), "date" if legacy else None)
                self.assertEqual(params["display"], "20")

    async def test_sort_filter_and_links(self):
        self.ledger()
        def row(day, title="test"):
            return dict(title=title, link="https://news.test/" + str(day), originallink="javascript:x",
                        pubDate=f"Mon, {day:02} Jan 2024 12:00:00 +0900")
        self.send.return_value = httpx.Response(200, json={"total": 900, "items": [
            row(1), row(3), row(2, "test excluded"), row(4, "other"), dict(row(5), link="data:x")]})
        result = await self.s.fetch_news('+test -excluded')
        self.assertEqual(result.total, 200)
        self.assertEqual([x.link[-1] for x in result.items], ["3", "1"])
        self.assertFalse(any(x.originallink for x in result.items))

    async def test_limits(self):
        ledger = self.ledger()
        for i in range(5000):
            ledger.reserve(i // 20)
            if i == 19:
                with self.assertRaisesRegex(self.s.Failure, "rate_limit"):
                    ledger.reserve(.999)
        with self.assertRaisesRegex(self.s.Failure, "quota"):
            ledger.reserve(300)
        ledger.reserve(86400)
        self.assertGreater(ledger.status(10, 86400)["interval_seconds"], 120)

    async def test_cache(self):
        self.ledger()
        await asyncio.gather(*(self.s.fetch_news("same", refresh=True) for _ in range(10)))
        await self.s.fetch_news("same")
        self.assertEqual(self.send.await_count, 1)
        with patch("scraper.time.time", return_value=2000000000):
            await self.s.fetch_news("same")
        self.assertEqual(self.send.await_count, 2)

    async def test_backoff(self):
        for failure, code in ((httpx.ConnectError("private"), "network"),
                              (httpx.Response(429), "rate_limit"), (httpx.Response(500), "upstream"),
                              (httpx.Response(200, json={}), "upstream")):
            self.ledger()
            self.send.reset_mock()
            self.send.side_effect = [failure]
            for key in ("a", "b"):
                with self.assertRaisesRegex(self.s.Failure, code):
                    await self.s.fetch_news(key, refresh=True)
            self.assertEqual(self.send.await_count, 1)

class Integration(Offline, unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.limit = self.ledger()
        self.sid = secrets.token_urlsafe()
        self.main.sessions[self.sid] = self.main.Session("fixture", float("inf"))
        self.addCleanup(self.main.sessions.pop, self.sid, None)
        self.client = (self.sid, "browser")
        for mapping in (self.main.watchers, self.main.connections, self.main.last_seen,
                        self.main.latest, self.main.last_poll, self.main.history, self.main.delivered):
            self.addCleanup(mapping.clear)
        self.main.watchers["news"] = {self.client}
        self.main.last_seen[self.client] = time.monotonic()
        self.main.connections[self.client] = asyncio.Queue()

    async def test_revoked_stream(self):
        from fastapi import Request
        request = Request({"type": "http", "headers": [], "state": {"sid": self.sid}})
        response = await self.main.sse_notifications(request, "browser")
        events = response.body_iterator
        self.assertEqual(json.loads((await anext(events))[6:]),
                         dict(type="connected", replay_seconds=120, replay_limit=100))
        self.main.sessions.pop(self.sid)
        with self.assertRaises(StopAsyncIteration):
            await anext(events)
        self.assertNotIn(self.client, self.main.connections)

    async def test_polling(self):
        def data(n):
            return httpx.Response(200, json={"items": [{"link": f"https://example.test/{n}", "title": "news"}]})
        self.send.side_effect = [data(1), data(2)]
        await self.main.poll_once()
        await self.main.poll_once()
        self.assertEqual(self.send.await_count, 1)
        self.main.last_poll["news"] -= 120
        self.limit.cache.clear()
        await self.main.poll_once()
        self.assertEqual(self.send.await_count, 2)
        self.assertEqual(self.main.connections[self.client].get_nowait()[1]["keyword"], "news")
        self.assertEqual((await self.main.status())["active_keywords"], 1)

    async def test_shared_exhaustion(self):
        self.limit.db.executemany("INSERT INTO calls VALUES (?)", [(time.time() - 60,)] * 5000)
        self.limit.db.commit()
        await self.main.poll_once()
        for path in ("/api/search", "/search-results"):
            with TestClient(self.main.app, base_url="https://testserver") as client:
                client.cookies.set("session", self.sid)
                res = client.post(path, headers={"X-CSRF-Token": "fixture"},
                                  data={"keyword": "news", "refresh": "true"})
                self.assertEqual(res.status_code, 429)
                self.assertEqual(res.json(), {"error": "quota"})
        self.send.assert_not_awaited()
        self.assertTrue((await self.main.status())["limited"])
