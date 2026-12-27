"""Production routes with a fake session, in-memory quota and no external requests."""
import unittest
from unittest.mock import patch

import httpx
from bs4 import BeautifulSoup
from fastapi.testclient import TestClient

from test_server import Offline


def row(i, date="Fri, 23 Oct 2026 08:00:00 +0900", **values):
    return dict({"title": f"기사 {i}", "link": f"https://news.test/{i}", "pubDate": date}, **values)


class Production(Offline, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.limit = self.ledger()
        self.c = TestClient(self.main.app, base_url="https://testserver", follow_redirects=False)
        self.addCleanup(self.c.close)
        self.main.sessions["fixture"] = self.main.Session("csrf", float("inf"))
        self.addCleanup(self.main.sessions.pop, "fixture", None)
        self.c.cookies.set("session", "fixture")
        self.c.headers["X-CSRF-Token"] = "csrf"

    def collect(self, **kwargs):
        data = dict(keyword="기사", since="2026-10-23", until="2026-10-23", chunked="true")
        return self.c.post("/api/search/collect", data={**data, **kwargs})

    def test_templates(self):
        with patch.dict("os.environ", DEFAULT_KEYWORDS="one, two"):
            home = self.c.get("/")
        self.assertEqual(home.status_code, 200)
        self.assertEqual(home.context["default_keywords"], ["one", "two"])
        self.assertFalse(home.context["assistant_enabled"])
        self.assertEqual(self.c.get("/api/session").status_code, 200)
        self.assertEqual(self.c.get("/alerts-tab").status_code, 200)
        self.assertEqual(self.c.get("/clippings-tab").status_code, 200)
        self.send.assert_not_awaited()

    def test_access(self):
        self.c.headers.pop("X-CSRF-Token")
        self.assertEqual(self.collect().status_code, 403)
        self.c.cookies.clear()
        for path in ("/alerts-tab", "/api/session"):
            self.assertEqual(self.c.get(path).status_code, 401)
        self.assertEqual(self.collect().status_code, 401)
        self.send.assert_not_awaited()

    def test_production_terms_and_card(self):
        keyword = '+"방송 - 통신" "K-콘텐츠 + 정책" +심의 -재방송 -"광고 방송"'
        self.assertEqual(self.s.split_query(keyword),
                         ("K-콘텐츠 + 정책", ["방송 - 통신", "심의"], ["재방송", "광고 방송"]))
        item = row(1, title="K-콘텐츠 + 정책 &lt;img&gt;", description="방송 - 통신 심의",
                   originallink="https://m.biz.chosun.com/news/1")
        self.send.return_value = httpx.Response(200, json={"items": [item], "total": 1})
        response = self.c.post("/search-results", data={"keyword": keyword})
        soup = BeautifulSoup(response.text, "html.parser")
        self.assertEqual(soup.select_one(".search-results-list")["data-mode"], "latest")
        self.assertEqual(soup.select_one(".news-source").text, "조선비즈")
        self.assertEqual(soup.select_one(".news-title mark").text, "K-콘텐츠 + 정책")
        self.assertFalse(soup.select(".news-title img"))
        self.assertFalse(soup.select_one("[data-title-confirm]")["data-title-token"])
        self.assertTrue(response.context["page"].source_exhausted)
        self.assertEqual(self.send.await_count, 1)

    def test_period_raw_kst_dedup(self):
        early = "Thu, 22 Oct 2026 14:59:59 GMT"
        pages = [[row(i, early) for i in range(20)], [
            row(21, "Thu, 22 Oct 2026 15:00:00 GMT"),
            row(22, "Fri, 23 Oct 2026 14:59:59 GMT", originallink="https://press.test/id"),
            row(23, originallink="https://press.test/id?utm_source=news"),
            row(24, "Fri, 23 Oct 2026 15:00:00 GMT"), row(25, "invalid"),
            row(26, "Fri, 23 Oct 2026 08:00:00")]]
        self.send.side_effect = [httpx.Response(200, json={"items": rows, "total": 26}) for rows in pages]
        data = self.collect().json()
        self.assertEqual((data["article_count"], data["checked_count"], data["invalid_date_count"],
                          data["duplicate_count"]), (2, 26, 2, 1))
        self.assertTrue(data["complete"])
        self.assertFalse(data["limit_reached"])
        soup = BeautifulSoup(data["html"], "html.parser")
        self.assertEqual([c["data-title"] for c in soup.select(".news-card")], ["기사 22", "기사 21"])
        self.assertEqual(soup.select_one(".search-results-list")["data-mode"], "period")
        self.assertEqual(self.c.get("/api/status").json()["used"], 2)

    def test_capped_batch(self):
        def send(req, **kwargs):
            self.assertEqual(req.url.host, "openapi.naver.com")
            self.assertNotIn("sort", req.url.params)
            start = int(req.url.params["start"])
            self.assertLessEqual(start, 181)
            return httpx.Response(200, json={"items": [row(i) for i in range(start, start + 20)], "total": 200})
        self.send.side_effect = send
        result = self.collect(keyword='기사 +"기사"').json()
        self.assertEqual(self.send.await_count, 10)
        self.assertEqual(result["checked_count"], 200)
        self.assertEqual(len(BeautifulSoup(result["html"], "html.parser").select(".news-card")), 100)
        self.assertEqual(len(result["remaining"]), 100)
        self.assertIn("time_ago", result["remaining"][0])
        self.assertFalse(result["remaining"][0]["confirmation"])
        self.assertEqual(result["highlight_term"], "기사")
        self.assertTrue(result["limit_reached"])
        self.assertFalse(result["complete"])

    def test_failures(self):
        self.assertEqual(self.collect(since="2026-10-24").status_code, 400)
        self.assertEqual(self.collect(since="bad").json(), {"error": "invalid_request"})
        self.send.assert_not_awaited()
        self.send.return_value = httpx.Response(429)
        self.assertEqual(self.collect().json(), {"error": "rate_limit"})
        self.assertEqual(self.send.await_count, 1)

    def test_legacy_and_shared_budget(self):
        self.send.return_value = httpx.Response(200, json={"items": [row(1)], "total": 1})
        with patch.dict("os.environ", NAVER_POLICY="legacy"), patch("time.time", return_value=self.s.CUTOFF - 60):
            result = self.collect(chunked="false").json()
            params = self.send.call_args.args[0].url.params
            self.assertEqual((params["display"], params["sort"]), ("100", "date"))
            self.assertEqual(result["remaining"], [])
            self.assertEqual(result["article_count"], 1)
            self.assertEqual(self.c.get("/api/status").json()["used"], 1)
            self.limit.db.executemany("INSERT INTO calls VALUES (?)", [(self.s.CUTOFF - 120,)] * 4999)
            self.limit.db.commit()
            self.assertEqual(self.collect(keyword="other").json(), {"error": "quota"})
            self.assertEqual(self.send.await_count, 1)
