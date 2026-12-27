"""P1 search and stream regressions. Every upstream response is synthetic."""
import asyncio
import json
import unittest
from unittest.mock import patch

import httpx
from fastapi import Request
from fastapi.testclient import TestClient

from test_server import Offline


def row(i, **changes):
    return dict({"title": str(i), "link": f"https://example.test/{i}"}, **changes)


def payload(event):
    return json.loads(next(line[6:] for line in event.splitlines() if line.startswith("data: ")))


class Search(Offline, unittest.TestCase):
    def test_short_pages_and_legacy_limits(self):
        data = {"items": [row(1), row(2)], "total": 1200}
        modern = self.s.parse_page(data, "base", 20, False, 179)
        legacy = self.s.parse_page(data, "base", 20, True, 999)
        self.assertEqual((modern.next_start, modern.total), (181, 200))
        self.assertEqual((legacy.next_start, legacy.total), (0, 1200))
        self.assertEqual(self.s.parse_page({"items": [], "total": 120}, "base", 20, False).next_start, 0)

    def test_pagination(self):
        self.ledger()
        self.main.sessions["fixture"] = self.main.Session("fixture", float("inf"))
        self.addCleanup(self.main.sessions.pop, "fixture", None)
        c = TestClient(self.main.app, base_url="https://testserver")
        self.addCleanup(c.close)
        c.cookies.set("session", "fixture")
        c.headers["X-CSRF-Token"] = "fixture"
        data = {"keyword": 'base +"없음"'}
        self.send.return_value = httpx.Response(200, json={"items": [row(i) for i in range(20)], "total": 999})
        expected = dict(items=[], raw_count=20, total=200, next_start=21, has_more=True)
        self.assertEqual(c.post("/api/search", data=data).json(), expected)
        self.assertEqual(self.send.call_args.args[0].url.params["query"], "base")
        headers = c.post("/search-results", data=data).headers
        self.assertEqual([headers["X-" + name] for name in ("Raw-Count", "Total", "Next-Start", "Has-More")],
                         ["20", "200", "21", "1"])
        end = c.post("/api/search", data=dict(data, start=181)).json()
        self.assertEqual(end, dict(expected, next_start=0, has_more=False))
        self.assertEqual(c.post("/api/search", data=dict(data, start=182)).status_code, 400)
        self.assertEqual(self.send.await_count, 2)

    def test_phrases(self):
        kw = 'C++ COVID-19 x+y +' + json.dumps('some "phrase"') + ' -"bad phrase" -legacy'
        desc = 'Some &quot;PHRASE&quot;'
        rows = [row(1, description=desc), row(2, title="BAD PHRASE", description=desc),
                row(3, title=desc, description="legacy"), row(4, title="some")]
        page = self.s.parse_page({"items": rows}, kw, 20, False)
        self.assertEqual([r.title for r in page.items], ["1"])

    def test_aliases(self):
        a = row(1, link="https://n.news.naver.com/mnews/article/001/123?sid=100",
                originallink="https://Example.test:443/story?utm_medium=x&b=1&a=2#frag")
        b = row(2, link="http://news.naver.com/main/read.naver?aid=123&oid=001",
                originallink="https://example.test/story?a=2&b=1")
        one, two = [self.s.parse_page({"items": [r]}, "term", 20, False).items[0] for r in (a, b)]
        self.assertEqual(one.aliases, two.aliases)
        self.assertEqual(len(one.aliases), 2)
        self.assertEqual(one.article_id, one.aliases[0])
        self.assertNotIn("https", one.article_id)


class Alerts(Offline, unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.ledger()
        self.m = self.main
        self.sid = "test-sid"
        self.m.sessions[self.sid] = self.m.Session("csrf", float("inf"))
        self.addCleanup(self.m.prune)
        self.addCleanup(self.m.sessions.pop, self.sid, None)
        self.client = (self.sid, "tab")
        self.request = Request({"type": "http", "headers": [], "state": {"sid": self.sid}})
        self.events = await self.connect()
        await self.m.watch(self.request, "news", "tab")

    async def connect(self, tab="tab", cursor="", header=""):
        self.request.scope["headers"] = [(b"last-event-id", header.encode())] if header else []
        req = Request(self.request.scope)
        response = await self.m.sse_notifications(req, tab, cursor)
        stream = response.body_iterator
        async def close_stream():
            await stream.aclose()
        self.addAsyncCleanup(close_stream)
        self.assertEqual(payload(await anext(stream)), dict(type="connected", replay_limit=100, replay_seconds=120))
        return stream

    async def tick(self, rows):
        for kw in self.m.last_poll:
            self.m.last_poll[kw] -= 1000
        self.s.budget.cache.clear()
        self.send.return_value = httpx.Response(200, json={"items": rows})
        await self.m.poll_once()

    async def receive(self, stream):
        msg = await asyncio.wait_for(anext(stream), 1)
        data = payload(msg)
        self.assertIn("id: " + data["event_id"] + "\n", msg)
        self.assertEqual(data["article_id"], data["item"]["article_id"])
        self.assertEqual(data["type"], "article")
        self.assertIn("timestamp", data)
        return data

    async def test_arrivals_rerank_and_reappearance(self):
        await self.tick([])
        await self.tick([row(1), row(2)])
        a, b = await self.receive(self.events), await self.receive(self.events)
        self.assertNotEqual(a["event_id"], b["event_id"])
        await self.tick([row(2), row(1)])
        await self.tick([])
        await self.tick([row(1), row(3)])
        self.assertEqual((await self.receive(self.events))["item"]["title"], "3")
        self.assertTrue(self.m.connections[self.client].empty())

    async def test_clients_and_overlap(self):
        other = await self.connect("other")
        await self.m.watch(self.request, "world", "tab")
        await self.m.watch(self.request, "world", "other")
        await self.tick([row(1)])
        await self.tick([row(1), row(2)])
        a, b = await asyncio.gather(self.receive(self.events), self.receive(other))
        self.assertEqual(a["article_id"], b["article_id"])
        self.assertEqual(b["keyword"], "world")
        self.assertTrue(self.m.connections[self.client].empty())

    async def test_reconnect_cursor_and_authorization(self):
        await self.tick([])
        await self.tick([row(1), row(2), row(3)])
        first = await self.receive(self.events)
        replacement = await self.connect(cursor=first["event_id"])
        await self.events.aclose()
        second = await self.receive(replacement)
        self.assertEqual(second["item"]["title"], "2")
        newest = await self.connect(cursor=first["event_id"], header=second["event_id"])
        self.assertEqual((await self.receive(newest))["item"]["title"], "3")
        await self.m.unwatch(self.request, "news", "tab")
        await self.m.watch(self.request, "news", "tab")
        clean = await self.connect()
        await self.tick([])
        await self.tick([row(4)])
        self.assertEqual((await self.receive(clean))["item"]["title"], "4")

    async def test_recovery(self):
        await self.tick([row(1)])
        self.send.side_effect = httpx.ConnectError("fixture")
        with self.assertRaisesRegex(self.s.Failure, "network"):
            await self.tick([])
        self.send.side_effect = None
        self.s.budget.retry = 0
        await self.tick([row(1), row(2)])
        self.assertEqual((await self.receive(self.events))["item"]["title"], "2")

    async def test_limits_and_expiry(self):
        with patch.object(self.m, "MAX_CLIENTS", 1):
            with self.assertRaisesRegex(self.s.Failure, "rate_limit"):
                await self.m.watch(self.request, "other", "other")
        with patch.object(self.m, "MAX_KEYWORDS", 1):
            with self.assertRaisesRegex(self.s.Failure, "rate_limit"):
                await self.m.watch(self.request, "other", "tab")
        self.assertEqual(self.m.subscriptions(self.client), {"news"})
        with patch.object(self.m, "SEEN_LIMIT", 2):
            await self.tick([row(1), row(2), row(3)])
            self.assertEqual(len(self.m.latest["news"]), 2)
            with patch.object(self.m, "SEEN_SECONDS", 0):
                self.m.prune()
                self.assertFalse(self.m.latest["news"])
        await self.tick([row(4)])
        self.assertTrue(self.m.history[self.client])
        with patch.object(self.m, "REPLAY_SECONDS", 0):
            self.m.prune()
        for registry in (self.m.connections, self.m.delivered, self.m.history, self.m.last_seen):
            self.assertNotIn(self.client, registry)

    async def test_heartbeat_and_expired_replay(self):
        await self.tick([])
        await self.tick([row(1)])
        ts, msg = self.m.history[self.client].pop()
        self.m.history[self.client].append((ts - 121, msg))
        stream = await self.connect()

        async def timeout(waiter, timeout):
            waiter.close()
            self.assertAlmostEqual(timeout, 20, delta=0.1)
            raise asyncio.TimeoutError

        with patch("main.asyncio.wait_for", timeout):
            self.assertEqual(payload(await anext(stream)), {"type": "ping"})

    async def test_offline_resume_and_alias_overlap(self):
        other = await self.connect("other")
        await self.m.watch(self.request, "news", "other")
        await self.tick([])
        await self.events.aclose()
        await self.tick([row(1, originallink="https://example.test/story?utm_source=a")])
        await self.tick([row(2, originallink="https://example.test/story")])
        replay = await self.connect()
        self.assertEqual((await self.receive(replay))["item"]["title"], "1")
        self.assertEqual(len(self.m.history[self.client]), 1)
        self.assertEqual((await self.receive(other))["item"]["title"], "1")

    async def test_replay_limit_expiry_cleanup(self):
        await self.tick([])
        for i in range(6):
            await self.tick([row(n) for n in range(i * 20, (i + 1) * 20)])
        self.assertLessEqual(self.m.connections[self.client].qsize(), 100)
        replay = await self.connect()
        self.assertEqual((await self.receive(replay))["item"]["title"], "20")
        await replay.aclose()
        self.m.last_seen[self.client] -= 121
        self.m.prune()
        self.assertNotIn(self.client, self.m.last_seen)
        self.assertNotIn("news", self.m.watchers)
        self.assertNotIn("news", self.m.last_poll)
